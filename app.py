import io
import mimetypes
import os
import uuid
import zipfile
from datetime import datetime, timezone
from functools import wraps
from dotenv import load_dotenv

load_dotenv()
env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
if os.path.exists(env_path):
    load_dotenv(env_path)

from flask import Flask, render_template, request, redirect, url_for, flash, jsonify, send_from_directory
from flask_login import LoginManager, UserMixin, login_user, logout_user, login_required, current_user
from flask_socketio import SocketIO, emit, join_room
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import or_
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__)
app.config["SECRET_KEY"] = os.getenv("SECRET_KEY", "change-this-secret-before-deployment")
app.config["SQLALCHEMY_DATABASE_URI"] = os.getenv(
    "DATABASE_URL", "mysql+pymysql://root:password@localhost/realtime_chat"
)
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {"pool_pre_ping": True}
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # 25 MB max total request payload

UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uploads", "chat_files")
os.makedirs(UPLOAD_DIR, exist_ok=True)
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB per file

AVATAR_UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uploads", "avatars")
os.makedirs(AVATAR_UPLOAD_DIR, exist_ok=True)
MAX_AVATAR_SIZE = 5 * 1024 * 1024  # 5 MB per avatar
ALLOWED_AVATAR_EXTENSIONS = {"jpg", "jpeg", "png", "webp"}

ALLOWED_EXTENSIONS = {
    # Images
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    # Documents
    "pdf": "application/pdf",
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain",
    "xls": "application/vnd.ms-excel",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt": "application/vnd.ms-powerpoint",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

IMAGE_EXTENSIONS = {"jpg", "jpeg", "png", "gif", "webp"}


def validate_file_content(file_bytes, ext):
    ext = ext.lower()
    if ext in ["jpg", "jpeg"]:
        if not file_bytes.startswith(b"\xff\xd8"):
            return False, "Invalid JPEG file content."
    elif ext == "png":
        if not file_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            return False, "Invalid PNG file content."
    elif ext == "gif":
        if not (file_bytes.startswith(b"GIF87a") or file_bytes.startswith(b"GIF89a")):
            return False, "Invalid GIF file content."
    elif ext == "webp":
        if not (file_bytes.startswith(b"RIFF") and len(file_bytes) >= 12 and file_bytes[8:12] == b"WEBP"):
            return False, "Invalid WEBP file content."
    elif ext == "pdf":
        if not file_bytes.startswith(b"%PDF-"):
            return False, "Invalid PDF file content."
    elif ext in ["docx", "xlsx", "pptx"]:
        if not file_bytes.startswith(b"PK\x03\x04"):
            return False, f"Invalid {ext.upper()} file content."
        try:
            with zipfile.ZipFile(io.BytesIO(file_bytes)) as z:
                if z.testzip() is not None:
                    return False, f"Corrupt {ext.upper()} archive."
        except Exception:
            return False, f"Invalid {ext.upper()} file structure."
    elif ext in ["doc", "xls", "ppt"]:
        if not file_bytes.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
            return False, f"Invalid {ext.upper()} file content."
    elif ext == "txt":
        if b"\x00" in file_bytes:
            return False, "Invalid text file content (contains binary null characters)."
        try:
            file_bytes.decode("utf-8")
        except UnicodeDecodeError:
            try:
                file_bytes.decode("latin-1")
            except Exception:
                return False, "Invalid text file encoding."

    return True, None

db = SQLAlchemy(app)
login_manager = LoginManager(app)
login_manager.login_view = "login"


@login_manager.unauthorized_handler
def unauthorized():
    if request.path.startswith("/api/"):
        return jsonify(error="Authentication required."), 401
    return redirect(url_for("login"))


socketio = SocketIO(app, cors_allowed_origins=[], async_mode="threading")

# A process-local presence map. For multi-worker deployment, move this to Redis.
online_users = {}  # user_id -> set of socket session IDs


class User(UserMixin, db.Model):
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(40), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)
    display_name = db.Column(db.String(50), nullable=True)
    profile_picture = db.Column(db.String(255), nullable=True)
    about = db.Column(db.String(250), nullable=True, default="")
    status_message = db.Column(db.String(100), nullable=True, default="")
    last_seen = db.Column(db.DateTime, nullable=True, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, nullable=True, default=datetime.utcnow, onupdate=datetime.utcnow)

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    def get_display_name(self):
        return self.display_name if self.display_name and self.display_name.strip() else self.username

    def to_dict(self):
        return {
            "id": self.id,
            "username": self.username,
            "display_name": self.get_display_name(),
            "raw_display_name": self.display_name or "",
            "about": self.about or "",
            "status_message": self.status_message or "",
            "profile_picture": self.profile_picture,
            "avatar_url": f"/api/users/{self.id}/avatar" if self.profile_picture else None,
            "online": bool(online_users.get(self.id)),
            "last_seen": self.last_seen.replace(tzinfo=timezone.utc).isoformat() if self.last_seen else None,
            "created_at": self.created_at.replace(tzinfo=timezone.utc).isoformat() if self.created_at else None,
            "updated_at": self.updated_at.replace(tzinfo=timezone.utc).isoformat() if self.updated_at else None,
        }


class ChatGroup(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(80), nullable=False)
    created_by = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)


class GroupMember(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    group_id = db.Column(db.Integer, db.ForeignKey("chat_group.id"), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)
    is_admin = db.Column(db.Boolean, default=False, nullable=False)
    __table_args__ = (db.UniqueConstraint("group_id", "user_id"),)


SUPPORTED_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"]


class Message(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    sender_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, index=True)
    recipient_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=True, index=True)
    group_id = db.Column(db.Integer, db.ForeignKey("chat_group.id"), nullable=True, index=True)
    body = db.Column(db.String(4000), default="", nullable=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False, index=True)
    is_read = db.Column(db.Boolean, default=False, nullable=False)
    is_edited = db.Column(db.Boolean, default=False, nullable=False)
    edited_at = db.Column(db.DateTime, nullable=True)
    is_deleted = db.Column(db.Boolean, default=False, nullable=False)
    deleted_at = db.Column(db.DateTime, nullable=True)
    reply_to_id = db.Column(db.Integer, db.ForeignKey("message.id", ondelete="SET NULL"), nullable=True)
    attachments = db.relationship("Attachment", backref="message", cascade="all, delete-orphan", lazy="joined")


class Attachment(db.Model):
    __tablename__ = "attachment"
    id = db.Column(db.Integer, primary_key=True)
    message_id = db.Column(db.Integer, db.ForeignKey("message.id", ondelete="CASCADE"), nullable=False, index=True)
    original_filename = db.Column(db.String(255), nullable=False)
    stored_filename = db.Column(db.String(255), unique=True, nullable=False)
    mime_type = db.Column(db.String(128), nullable=False)
    file_size = db.Column(db.Integer, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)

    def is_image(self):
        ext = self.stored_filename.rsplit(".", 1)[-1].lower() if "." in self.stored_filename else ""
        return ext in IMAGE_EXTENSIONS or self.mime_type.startswith("image/")


class MessageReaction(db.Model):
    __tablename__ = "message_reaction"
    id = db.Column(db.Integer, primary_key=True)
    message_id = db.Column(db.Integer, db.ForeignKey("message.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, index=True)
    emoji = db.Column(db.String(16), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)
    __table_args__ = (db.UniqueConstraint("message_id", "user_id", name="uq_message_user_reaction"),)


class ConversationPreference(db.Model):
    __tablename__ = "conversation_preference"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    conversation_type = db.Column(db.String(10), nullable=False)  # 'user' or 'group'
    conversation_id = db.Column(db.Integer, nullable=False, index=True)
    is_pinned = db.Column(db.Boolean, default=False, nullable=False)
    pin_order = db.Column(db.Integer, default=0, nullable=False)
    is_archived = db.Column(db.Boolean, default=False, nullable=False)
    is_muted = db.Column(db.Boolean, default=False, nullable=False)
    last_read_message_id = db.Column(db.Integer, default=0, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)

    __table_args__ = (
        db.UniqueConstraint("user_id", "conversation_type", "conversation_id", name="uq_user_conv_pref"),
    )

    def to_conv_dict(self):
        return {
            "conversation_type": self.conversation_type,
            "conversation_id": self.conversation_id,
            "is_pinned": bool(self.is_pinned),
            "pin_order": self.pin_order,
            "is_archived": bool(self.is_archived),
            "is_muted": bool(self.is_muted),
            "last_read_message_id": self.last_read_message_id
        }


class NotificationPreference(db.Model):
    __tablename__ = "notification_preference"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), unique=True, nullable=False)
    browser_notifications_enabled = db.Column(db.Boolean, default=False, nullable=False)
    sound_enabled = db.Column(db.Boolean, default=True, nullable=False)
    mute_all = db.Column(db.Boolean, default=False, nullable=False)
    show_message_preview = db.Column(db.Boolean, default=True, nullable=False)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)

    def to_notif_dict(self):
        return {
            "browser_notifications_enabled": bool(self.browser_notifications_enabled),
            "sound_enabled": bool(self.sound_enabled),
            "mute_all": bool(self.mute_all),
            "show_message_preview": bool(self.show_message_preview)
        }


def get_or_create_notification_preference(user_id):
    pref = NotificationPreference.query.filter_by(user_id=user_id).first()
    if not pref:
        pref = NotificationPreference(
            user_id=user_id,
            browser_notifications_enabled=False,
            sound_enabled=True,
            mute_all=False,
            show_message_preview=True
        )
        db.session.add(pref)
        try:
            db.session.commit()
        except Exception:
            db.session.rollback()
            pref = NotificationPreference.query.filter_by(user_id=user_id).first()
    return pref


def get_or_create_conversation_preference(user_id, conv_type, conv_id):
    pref = ConversationPreference.query.filter_by(
        user_id=user_id, conversation_type=conv_type, conversation_id=conv_id
    ).first()
    if not pref:
        pref = ConversationPreference(
            user_id=user_id,
            conversation_type=conv_type,
            conversation_id=conv_id,
            is_pinned=False,
            pin_order=0,
            is_archived=False,
            is_muted=False,
            last_read_message_id=0
        )
        db.session.add(pref)
        try:
            db.session.commit()
        except Exception:
            db.session.rollback()
            pref = ConversationPreference.query.filter_by(
                user_id=user_id, conversation_type=conv_type, conversation_id=conv_id
            ).first()
    return pref


def get_unread_count(user_id, conv_type, conv_id):
    if conv_type == "user":
        return Message.query.filter(
            Message.sender_id == conv_id,
            Message.recipient_id == user_id,
            Message.group_id.is_(None),
            Message.is_read.is_(False),
            Message.is_deleted.is_(False)
        ).count()
    elif conv_type == "group":
        pref = ConversationPreference.query.filter_by(
            user_id=user_id, conversation_type="group", conversation_id=conv_id
        ).first()
        last_read_id = pref.last_read_message_id if pref else 0
        return Message.query.filter(
            Message.group_id == conv_id,
            Message.sender_id != user_id,
            Message.is_deleted.is_(False),
            Message.id > last_read_id
        ).count()
    return 0


def notify_message_created(message, payload):
    # 1. Emit new_message to all participants
    for uid in get_message_participant_user_ids(message):
        socketio.emit("new_message", payload, room=f"user:{uid}")
        if message.reply_to_id:
            socketio.emit("message_replied", payload, room=f"user:{uid}")

    # 2. Update unread counters and archive state
    if message.group_id:
        sender_pref = get_or_create_conversation_preference(message.sender_id, "group", message.group_id)
        sender_pref.last_read_message_id = message.id
        db.session.commit()

        members = GroupMember.query.filter_by(group_id=message.group_id).all()
        for m in members:
            if m.user_id != message.sender_id:
                m_pref = ConversationPreference.query.filter_by(
                    user_id=m.user_id, conversation_type="group", conversation_id=message.group_id
                ).first()
                if m_pref and m_pref.is_archived:
                    m_pref.is_archived = False
                    db.session.commit()
                    socketio.emit("conversation_unarchived", {
                        "conversation_type": "group",
                        "conversation_id": message.group_id
                    }, room=f"user:{m.user_id}")

                unread_cnt = get_unread_count(m.user_id, "group", message.group_id)
                socketio.emit("unread_update", {
                    "conversation_type": "group",
                    "conversation_id": message.group_id,
                    "unread_count": unread_cnt
                }, room=f"user:{m.user_id}")
    else:
        recipient_id = message.recipient_id
        if recipient_id:
            r_pref = ConversationPreference.query.filter_by(
                user_id=recipient_id, conversation_type="user", conversation_id=message.sender_id
            ).first()
            if r_pref and r_pref.is_archived:
                r_pref.is_archived = False
                db.session.commit()
                socketio.emit("conversation_unarchived", {
                    "conversation_type": "user",
                    "conversation_id": message.sender_id
                }, room=f"user:{recipient_id}")

            unread_cnt = get_unread_count(recipient_id, "user", message.sender_id)
            socketio.emit("unread_update", {
                "conversation_type": "user",
                "conversation_id": message.sender_id,
                "unread_count": unread_cnt
            }, room=f"user:{recipient_id}")


@login_manager.user_loader
def load_user(user_id):
    return db.session.get(User, int(user_id))


def is_group_member(group_id, user_id):
    return GroupMember.query.filter_by(group_id=group_id, user_id=user_id).first() is not None


def is_group_admin(group_id, user_id):
    return GroupMember.query.filter_by(group_id=group_id, user_id=user_id, is_admin=True).first() is not None


def get_group_admin_count(group_id):
    return GroupMember.query.filter_by(group_id=group_id, is_admin=True).count()


def can_user_access_message(message, user_id):
    if not message:
        return False
    if message.group_id:
        return is_group_member(message.group_id, user_id)
    return message.sender_id == user_id or message.recipient_id == user_id


def get_message_participant_user_ids(message):
    if not message:
        return []
    if message.group_id:
        members = GroupMember.query.filter_by(group_id=message.group_id).all()
        return [m.user_id for m in members]
    else:
        uids = {message.sender_id}
        if message.recipient_id:
            uids.add(message.recipient_id)
        return list(uids)


def message_payload(message):
    sender = db.session.get(User, message.sender_id)

    reply_data = None
    if message.reply_to_id:
        orig = db.session.get(Message, message.reply_to_id)
        if orig:
            orig_sender = db.session.get(User, orig.sender_id)
            reply_data = {
                "id": orig.id,
                "sender_id": orig.sender_id,
                "sender": orig_sender.username if orig_sender else "Unknown",
                "sender_display_name": orig_sender.get_display_name() if orig_sender else (orig_sender.username if orig_sender else "Unknown"),
                "sender_avatar_url": f"/api/users/{orig_sender.id}/avatar" if (orig_sender and orig_sender.profile_picture) else None,
                "body": "This message was deleted" if orig.is_deleted else orig.body,
                "is_deleted": bool(orig.is_deleted)
            }

    reactions_grouped = {}
    reactions_list = MessageReaction.query.filter_by(message_id=message.id).all()
    for r in reactions_list:
        u = db.session.get(User, r.user_id)
        uname = u.username if u else "User"
        if r.emoji not in reactions_grouped:
            reactions_grouped[r.emoji] = {"count": 0, "users": [], "usernames": []}
        reactions_grouped[r.emoji]["count"] += 1
        reactions_grouped[r.emoji]["users"].append(r.user_id)
        reactions_grouped[r.emoji]["usernames"].append(uname)

    reactions_payload = [
        {
            "emoji": emoji,
            "count": info["count"],
            "users": info["users"],
            "usernames": info["usernames"]
        }
        for emoji, info in reactions_grouped.items()
    ]

    display_body = "This message was deleted" if message.is_deleted else (message.body or "")

    attachments_payload = []
    if not message.is_deleted:
        for a in (message.attachments or []):
            attachments_payload.append({
                "id": a.id,
                "original_filename": a.original_filename,
                "mime_type": a.mime_type,
                "file_size": a.file_size,
                "is_image": a.is_image(),
                "download_url": f"/api/attachments/{a.id}/download",
                "preview_url": f"/api/attachments/{a.id}/preview"
            })

    return {
        "id": message.id,
        "sender_id": message.sender_id,
        "sender": sender.username if sender else "Unknown",
        "sender_display_name": sender.get_display_name() if sender else (sender.username if sender else "Unknown"),
        "sender_avatar_url": f"/api/users/{sender.id}/avatar" if (sender and sender.profile_picture) else None,
        "recipient_id": message.recipient_id,
        "group_id": message.group_id,
        "body": display_body,
        "is_read": message.is_read,
        "is_edited": bool(message.is_edited),
        "edited_at": message.edited_at.replace(tzinfo=timezone.utc).isoformat() if message.edited_at else None,
        "is_deleted": bool(message.is_deleted),
        "deleted_at": message.deleted_at.replace(tzinfo=timezone.utc).isoformat() if message.deleted_at else None,
        "reply_to_id": message.reply_to_id,
        "reply_to": reply_data,
        "reactions": reactions_payload,
        "attachments": attachments_payload,
        "timestamp": message.created_at.replace(
            tzinfo=timezone.utc
        ).isoformat()
    }



@app.route("/")
def index():
    if current_user.is_authenticated:
        return redirect(url_for("chat"))
    return redirect(url_for("login"))


@app.route("/register", methods=["GET", "POST"])
def register():
    if current_user.is_authenticated:
        return redirect(url_for("chat"))
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        if len(username) < 3 or len(username) > 40:
            flash("Username must be between 3 and 40 characters.", "error")
        elif len(password) < 8:
            flash("Password must contain at least 8 characters.", "error")
        elif User.query.filter_by(username=username).first():
            flash("That username is already taken.", "error")
        else:
            user = User(username=username)
            user.set_password(password)
            db.session.add(user)
            db.session.commit()
            login_user(user)
            return redirect(url_for("chat"))
    return render_template("auth.html", mode="register")


@app.route("/login", methods=["GET", "POST"])
def login():
    if current_user.is_authenticated:
        return redirect(url_for("chat"))
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        user = User.query.filter_by(username=username).first()
        if user and user.check_password(password):
            login_user(user)
            return redirect(url_for("chat"))
        flash("Incorrect username or password.", "error")
    return render_template("auth.html", mode="login")


@app.route("/logout", methods=["POST"])
@login_required
def logout():
    logout_user()
    return redirect(url_for("login"))


@app.route("/chat")
@login_required
def chat():
    users = User.query.filter(User.id != current_user.id).order_by(User.username).all()
    groups = (
        db.session.query(ChatGroup)
        .join(GroupMember, GroupMember.group_id == ChatGroup.id)
        .filter(GroupMember.user_id == current_user.id)
        .order_by(ChatGroup.name)
        .all()
    )
    prefs = ConversationPreference.query.filter_by(user_id=current_user.id).all()
    pref_map = {f"{p.conversation_type}:{p.conversation_id}": p for p in prefs}
    notif_pref = get_or_create_notification_preference(current_user.id)

    unread_counts = {}
    for u in users:
        cnt = get_unread_count(current_user.id, "user", u.id)
        if cnt > 0:
            unread_counts[f"user:{u.id}"] = cnt

    for g in groups:
        cnt = get_unread_count(current_user.id, "group", g.id)
        if cnt > 0:
            unread_counts[f"group:{g.id}"] = cnt

    return render_template(
        "chat.html",
        users=users,
        groups=groups,
        pref_map=pref_map,
        notif_pref=notif_pref,
        unread_counts=unread_counts
    )


@app.route("/api/groups", methods=["POST"])
@login_required
def create_group():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    member_ids = data.get("member_ids") or []
    if not name or len(name) > 80:
        return jsonify(error="Enter a group name (maximum 80 characters)."), 400

    group = ChatGroup(name=name, created_by=current_user.id)
    db.session.add(group)
    db.session.flush()

    # The group creator automatically becomes its admin
    db.session.add(GroupMember(group_id=group.id, user_id=current_user.id, is_admin=True))

    added_uids = []
    if isinstance(member_ids, list):
        for value in member_ids:
            try:
                uid = int(value)
                if uid != current_user.id and db.session.get(User, uid):
                    db.session.add(GroupMember(group_id=group.id, user_id=uid, is_admin=False))
                    added_uids.append(uid)
            except (TypeError, ValueError):
                continue
    db.session.commit()

    # Real-time notify added members
    for uid in added_uids:
        socketio.emit(
            "group_member_added",
            {
                "group_id": group.id,
                "group_name": group.name,
                "added_user_ids": [uid],
                "added_usernames": [getattr(db.session.get(User, uid), "username", "")],
                "added_by": current_user.username
            },
            room=f"user:{uid}"
        )

    return jsonify(id=group.id, name=group.name), 201


# GET: View group details and admins
@app.route("/api/groups/<int:group_id>", methods=["GET"])
@login_required
def get_group_info(group_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    admin_records = (
        db.session.query(User.username)
        .join(GroupMember, GroupMember.user_id == User.id)
        .filter(GroupMember.group_id == group_id, GroupMember.is_admin == True)
        .order_by(User.username)
        .all()
    )
    admin_names = [a[0] for a in admin_records]
    member_count = GroupMember.query.filter_by(group_id=group_id).count()

    return jsonify(
        id=group.id,
        name=group.name,
        created_by=group.created_by,
        member_count=member_count,
        admins=admin_names,
        is_admin=is_group_admin(group_id, current_user.id)
    )


# PATCH: Update group name (admin only)
@app.route("/api/groups/<int:group_id>", methods=["PATCH"])
@login_required
def update_group(group_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    if not is_group_admin(group_id, current_user.id):
        return jsonify(error="Only group admins can change group settings."), 403

    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name or len(name) > 80:
        return jsonify(error="Enter a group name (maximum 80 characters)."), 400

    group.name = name
    db.session.commit()

    # Notify all members of name change
    members = GroupMember.query.filter_by(group_id=group_id).all()
    for m in members:
        socketio.emit(
            "group_renamed",
            {
                "group_id": group_id,
                "name": name,
                "updated_by": current_user.username
            },
            room=f"user:{m.user_id}"
        )

    return jsonify(
        message="Group name updated successfully.",
        id=group.id,
        name=group.name
    ), 200


# GET: View group members
@app.route("/api/groups/<int:group_id>/members", methods=["GET"])
@login_required
def get_group_members(group_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    members = (
        db.session.query(User, GroupMember.is_admin)
        .join(GroupMember, GroupMember.user_id == User.id)
        .filter(GroupMember.group_id == group_id)
        .order_by(User.username)
        .all()
    )

    return jsonify([
        {
            "id": user.id,
            "username": user.username,
            "display_name": user.get_display_name(),
            "avatar_url": f"/api/users/{user.id}/avatar" if user.profile_picture else None,
            "status_message": user.status_message or "",
            "online": bool(online_users.get(user.id)),
            "is_admin": is_admin
        }
        for user, is_admin in members
    ])


# POST: Add members to an existing group (admin only)
@app.route("/api/groups/<int:group_id>/members", methods=["POST"])
@login_required
def add_group_members(group_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    if not is_group_admin(group_id, current_user.id):
        return jsonify(error="Only group admins can add members."), 403

    data = request.get_json(silent=True) or {}
    member_ids = data.get("member_ids")

    if member_ids is None or not isinstance(member_ids, list):
        return jsonify(error="Invalid member list."), 400

    added = []

    for uid in member_ids:
        try:
            uid = int(uid)
        except (TypeError, ValueError):
            continue

        if uid == current_user.id:
            continue

        if not db.session.get(User, uid):
            continue

        exists = GroupMember.query.filter_by(
            group_id=group_id,
            user_id=uid
        ).first()

        if not exists:
            db.session.add(
                GroupMember(
                    group_id=group_id,
                    user_id=uid,
                    is_admin=False
                )
            )
            added.append(uid)

    db.session.commit()

    if added:
        all_members = GroupMember.query.filter_by(group_id=group_id).all()
        added_users = User.query.filter(User.id.in_(added)).all()
        added_names = [u.username for u in added_users]
        for m in all_members:
            socketio.emit(
                "group_member_added",
                {
                    "group_id": group_id,
                    "group_name": group.name,
                    "added_user_ids": added,
                    "added_usernames": added_names,
                    "added_by": current_user.username
                },
                room=f"user:{m.user_id}"
            )

    return jsonify(
        message="Members added successfully.",
        added=added
    ), 200


# DELETE: Remove a member from the group (admin only)
@app.route("/api/groups/<int:group_id>/members/<int:user_id>", methods=["DELETE"])
@login_required
def remove_group_member(group_id, user_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    if not is_group_admin(group_id, current_user.id):
        return jsonify(error="Only group admins can remove members."), 403

    target_member = GroupMember.query.filter_by(
        group_id=group_id,
        user_id=user_id
    ).first()

    if not target_member:
        return jsonify(error="User is not a member of this group."), 404

    # Prevent removing the last admin
    if target_member.is_admin and get_group_admin_count(group_id) <= 1:
        return jsonify(error="Cannot remove the only group admin. Promote another member first."), 400

    target_user = db.session.get(User, user_id)
    target_username = target_user.username if target_user else "User"

    db.session.delete(target_member)
    db.session.commit()

    # Notify remaining members and the removed member
    remaining_members = GroupMember.query.filter_by(group_id=group_id).all()
    for m in remaining_members:
        socketio.emit(
            "group_member_removed",
            {
                "group_id": group_id,
                "group_name": group.name,
                "user_id": user_id,
                "username": target_username,
                "removed_by": current_user.username
            },
            room=f"user:{m.user_id}"
        )
    # Also notify the removed user
    socketio.emit(
        "group_member_removed",
        {
            "group_id": group_id,
            "group_name": group.name,
            "user_id": user_id,
            "username": target_username,
            "removed_by": current_user.username
        },
        room=f"user:{user_id}"
    )

    return jsonify(
        message="Member removed successfully.",
        removed_id=user_id
    ), 200


# PATCH: Promote or demote a group member's role (admin only)
@app.route("/api/groups/<int:group_id>/members/<int:user_id>/role", methods=["PATCH"])
@login_required
def update_member_role(group_id, user_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    if not is_group_member(group_id, current_user.id):
        return jsonify(error="Access denied."), 403

    if not is_group_admin(group_id, current_user.id):
        return jsonify(error="Only group admins can change member roles."), 403

    target_member = GroupMember.query.filter_by(
        group_id=group_id,
        user_id=user_id
    ).first()

    if not target_member:
        return jsonify(error="User is not a member of this group."), 404

    data = request.get_json(silent=True) or {}
    if "is_admin" in data:
        new_is_admin = bool(data["is_admin"])
    elif "role" in data:
        role_str = str(data["role"]).strip().lower()
        if role_str not in ["admin", "member"]:
            return jsonify(error="Invalid role specified. Use 'admin' or 'member'."), 400
        new_is_admin = (role_str == "admin")
    else:
        return jsonify(error="Role not specified."), 400

    # Prevent demoting the last admin
    if not new_is_admin and target_member.is_admin and get_group_admin_count(group_id) <= 1:
        return jsonify(error="Cannot demote the only group admin. Promote another member first."), 400

    target_member.is_admin = new_is_admin
    db.session.commit()

    target_user = db.session.get(User, user_id)
    target_username = target_user.username if target_user else "User"

    # Notify all members
    members = GroupMember.query.filter_by(group_id=group_id).all()
    for m in members:
        socketio.emit(
            "group_role_updated",
            {
                "group_id": group_id,
                "group_name": group.name,
                "user_id": user_id,
                "username": target_username,
                "is_admin": new_is_admin,
                "updated_by": current_user.username
            },
            room=f"user:{m.user_id}"
        )

    return jsonify(
        message="Member role updated successfully.",
        user_id=user_id,
        is_admin=new_is_admin
    ), 200


# POST: Leave a group (regular members or admins if not the only admin)
@app.route("/api/groups/<int:group_id>/leave", methods=["POST"])
@login_required
def leave_group(group_id):
    group = db.session.get(ChatGroup, group_id)
    if not group:
        return jsonify(error="Group not found."), 404

    membership = GroupMember.query.filter_by(
        group_id=group_id,
        user_id=current_user.id
    ).first()

    if not membership:
        return jsonify(error="You are not a member of this group."), 403

    # A group admin cannot leave if they are the only admin and there are other members
    if membership.is_admin and get_group_admin_count(group_id) <= 1:
        total_members = GroupMember.query.filter_by(group_id=group_id).count()
        if total_members > 1:
            return jsonify(error="You are the only admin. Promote another member to admin before leaving."), 400

    group_name = group.name
    db.session.delete(membership)
    db.session.commit()

    # Notify remaining members
    remaining = GroupMember.query.filter_by(group_id=group_id).all()
    for m in remaining:
        socketio.emit(
            "group_member_left",
            {
                "group_id": group_id,
                "group_name": group_name,
                "user_id": current_user.id,
                "username": current_user.username
            },
            room=f"user:{m.user_id}"
        )

    return jsonify(message="You have left the group."), 200


@app.route("/api/users", methods=["GET"])
@login_required
def get_users():
    users = User.query.filter(User.id != current_user.id).order_by(User.username).all()
    return jsonify([
        {
            "id": user.id,
            "username": user.username,
            "display_name": user.get_display_name(),
            "avatar_url": f"/api/users/{user.id}/avatar" if user.profile_picture else None,
            "status_message": user.status_message or "",
            "online": bool(online_users.get(user.id)),
            "last_seen": user.last_seen.replace(tzinfo=timezone.utc).isoformat() if user.last_seen else None
        }
        for user in users
    ])





@app.route("/api/history")
@login_required
def history():
    kind = request.args.get("kind")
    try:
        target_id = int(request.args.get("id", "0"))
    except ValueError:
        return jsonify(error="Invalid conversation."), 400

    query = Message.query
    if kind == "user":
        other = db.session.get(User, target_id)
        if not other or other.id == current_user.id:
            return jsonify(error="User not found."), 404
        query = query.filter(
            Message.group_id.is_(None),
            or_(
                (Message.sender_id == current_user.id) & (Message.recipient_id == target_id),
                (Message.sender_id == target_id) & (Message.recipient_id == current_user.id)
            )
        )
    elif kind == "group":
        if not is_group_member(target_id, current_user.id):
            return jsonify(error="You are not a member of this group."), 403
        query = query.filter_by(group_id=target_id)
    else:
        return jsonify(error="Invalid conversation type."), 400

    messages = query.order_by(Message.created_at.desc()).limit(100).all()
    messages.reverse()
    return jsonify([message_payload(m) for m in messages])


# PATCH: Edit own message
@app.route("/api/messages/<int:message_id>", methods=["PATCH"])
@login_required
def edit_message(message_id):
    message = db.session.get(Message, message_id)
    if not message:
        return jsonify(error="Message not found."), 404

    if not can_user_access_message(message, current_user.id):
        return jsonify(error="Access denied."), 403

    if message.sender_id != current_user.id:
        return jsonify(error="You can only edit your own messages."), 403

    if message.is_deleted:
        return jsonify(error="Cannot edit a deleted message."), 400

    data = request.get_json(silent=True) or {}
    body = (data.get("body") or "").strip()
    if not body or len(body) > 4000:
        return jsonify(error="Message content is empty or exceeds limit."), 400

    message.body = body
    message.is_edited = True
    message.edited_at = datetime.utcnow()
    db.session.commit()

    payload = message_payload(message)
    for uid in get_message_participant_user_ids(message):
        socketio.emit("message_edited", payload, room=f"user:{uid}")

    return jsonify(message="Message updated successfully.", **payload), 200


# DELETE: Soft-delete own message
@app.route("/api/messages/<int:message_id>", methods=["DELETE"])
@login_required
def delete_message(message_id):
    message = db.session.get(Message, message_id)
    if not message:
        return jsonify(error="Message not found."), 404

    if not can_user_access_message(message, current_user.id):
        return jsonify(error="Access denied."), 403

    if message.sender_id != current_user.id:
        return jsonify(error="You can only delete your own messages."), 403

    if not message.is_deleted:
        message.is_deleted = True
        message.deleted_at = datetime.utcnow()
        message.body = "This message was deleted"
        db.session.commit()

    payload = message_payload(message)
    for uid in get_message_participant_user_ids(message):
        socketio.emit("message_deleted", payload, room=f"user:{uid}")

    return jsonify(message="Message deleted successfully.", id=message.id, is_deleted=True), 200


# POST: Add or change emoji reaction
@app.route("/api/messages/<int:message_id>/reactions", methods=["POST"])
@login_required
def add_or_change_reaction(message_id):
    message = db.session.get(Message, message_id)
    if not message:
        return jsonify(error="Message not found."), 404

    if not can_user_access_message(message, current_user.id):
        return jsonify(error="Access denied."), 403

    if message.is_deleted:
        return jsonify(error="Cannot react to a deleted message."), 400

    data = request.get_json(silent=True) or {}
    emoji = (data.get("emoji") or "").strip()
    if emoji not in SUPPORTED_REACTIONS:
        return jsonify(error=f"Unsupported reaction emoji. Supported: {', '.join(SUPPORTED_REACTIONS)}"), 400

    existing = MessageReaction.query.filter_by(message_id=message_id, user_id=current_user.id).first()
    is_change = False

    if existing:
        if existing.emoji == emoji:
            return jsonify(error="You have already reacted with this emoji.", duplicate=True), 400
        existing.emoji = emoji
        existing.created_at = datetime.utcnow()
        is_change = True
    else:
        new_reaction = MessageReaction(message_id=message_id, user_id=current_user.id, emoji=emoji)
        db.session.add(new_reaction)

    db.session.commit()

    payload = message_payload(message)
    event_data = {
        "message_id": message.id,
        "reactions": payload["reactions"],
        "user_id": current_user.id,
        "username": current_user.username,
        "emoji": emoji,
        "is_change": is_change
    }
    for uid in get_message_participant_user_ids(message):
        socketio.emit("reaction_added", event_data, room=f"user:{uid}")

    status_code = 200 if is_change else 201
    return jsonify(
        message="Reaction updated successfully." if is_change else "Reaction added successfully.",
        reactions=payload["reactions"],
        emoji=emoji
    ), status_code


# DELETE: Remove emoji reaction
@app.route("/api/messages/<int:message_id>/reactions", methods=["DELETE"])
@login_required
def remove_reaction(message_id):
    message = db.session.get(Message, message_id)
    if not message:
        return jsonify(error="Message not found."), 404

    if not can_user_access_message(message, current_user.id):
        return jsonify(error="Access denied."), 403

    existing = MessageReaction.query.filter_by(message_id=message_id, user_id=current_user.id).first()
    if not existing:
        return jsonify(error="Reaction not found."), 404

    removed_emoji = existing.emoji
    db.session.delete(existing)
    db.session.commit()

    payload = message_payload(message)
    event_data = {
        "message_id": message.id,
        "reactions": payload["reactions"],
        "user_id": current_user.id,
        "username": current_user.username,
        "removed_emoji": removed_emoji
    }
    for uid in get_message_participant_user_ids(message):
        socketio.emit("reaction_removed", event_data, room=f"user:{uid}")

    return jsonify(
        message="Reaction removed successfully.",
        reactions=payload["reactions"],
        removed_emoji=removed_emoji
    ), 200


# POST: Upload attachment(s) to conversation
@app.route("/api/upload", methods=["POST"])
@app.route("/api/messages/upload", methods=["POST"])
@login_required
def upload_file():
    kind = (request.form.get("kind") or "").strip().lower()
    target_id_raw = (
        request.form.get("id")
        or request.form.get("target_id")
        or request.form.get("recipient_id")
        or request.form.get("group_id")
    )

    if not kind:
        if request.form.get("recipient_id"):
            kind = "user"
            target_id_raw = request.form.get("recipient_id")
        elif request.form.get("group_id"):
            kind = "group"
            target_id_raw = request.form.get("group_id")

    if kind not in ["user", "group"]:
        return jsonify(error="Invalid conversation type. Must be 'user' or 'group'."), 400

    try:
        target_id = int(target_id_raw)
    except (TypeError, ValueError):
        return jsonify(error="Invalid conversation recipient or group ID."), 400

    if kind == "user":
        recipient = db.session.get(User, target_id)
        if not recipient or recipient.id == current_user.id:
            return jsonify(error="Invalid recipient."), 404
    else:
        group = db.session.get(ChatGroup, target_id)
        if not group:
            return jsonify(error="Group not found."), 404
        if not is_group_member(target_id, current_user.id):
            return jsonify(error="You are not a member of this group."), 403

    # Collect files
    file_list = []
    for key in request.files:
        file_list.extend(request.files.getlist(key))

    file_list = [f for f in file_list if f and f.filename and f.filename.strip()]

    body = (request.form.get("body") or "").strip()
    if len(body) > 4000:
        return jsonify(error="Message content exceeds maximum allowed length."), 400

    if not file_list and not body:
        return jsonify(error="Cannot send an empty message without attachments."), 400

    # Validate each file
    processed_files = []
    for f in file_list:
        raw_name = f.filename.strip()

        # Reject path traversal attempts
        if ".." in raw_name or "/" in raw_name or "\\" in raw_name:
            return jsonify(error="Path traversal attempts are rejected."), 400

        clean_name = os.path.basename(raw_name)
        if not clean_name or "." not in clean_name:
            return jsonify(error="Invalid or missing file extension."), 400

        ext = clean_name.rsplit(".", 1)[-1].lower()
        if ext not in ALLOWED_EXTENSIONS:
            return jsonify(error=f"Unsupported file extension '.{ext}'."), 400

        file_bytes = f.read()
        if len(file_bytes) == 0:
            return jsonify(error=f"File '{clean_name}' is empty."), 400

        if len(file_bytes) > MAX_FILE_SIZE:
            return jsonify(error=f"File '{clean_name}' exceeds maximum allowed size of 10 MB."), 400

        is_valid, err_msg = validate_file_content(file_bytes, ext)
        if not is_valid:
            return jsonify(error=err_msg or "Invalid file content."), 400

        mime = ALLOWED_EXTENSIONS[ext]
        unique_stored_name = f"{uuid.uuid4().hex}.{ext}"

        processed_files.append((clean_name, unique_stored_name, mime, len(file_bytes), file_bytes))

    # Parse reply_to_id
    reply_id = None
    raw_reply_to = request.form.get("reply_to_id")
    if raw_reply_to:
        try:
            cand_id = int(raw_reply_to)
            orig_msg = db.session.get(Message, cand_id)
            if orig_msg and can_user_access_message(orig_msg, current_user.id):
                if kind == "user" and not orig_msg.group_id and (
                    (orig_msg.sender_id == current_user.id and orig_msg.recipient_id == target_id) or
                    (orig_msg.sender_id == target_id and orig_msg.recipient_id == current_user.id)
                ):
                    reply_id = cand_id
                elif kind == "group" and orig_msg.group_id == target_id:
                    reply_id = cand_id
        except (TypeError, ValueError):
            reply_id = None

    # Write files to disk
    for clean_name, unique_stored_name, mime, file_size, file_bytes in processed_files:
        dest_path = os.path.join(UPLOAD_DIR, unique_stored_name)
        with open(dest_path, "wb") as out_f:
            out_f.write(file_bytes)

    # Save to database
    message = Message(
        sender_id=current_user.id,
        recipient_id=target_id if kind == "user" else None,
        group_id=target_id if kind == "group" else None,
        body=body,
        reply_to_id=reply_id
    )
    db.session.add(message)
    db.session.flush()

    for clean_name, unique_stored_name, mime, file_size, _ in processed_files:
        att = Attachment(
            message_id=message.id,
            original_filename=clean_name,
            stored_filename=unique_stored_name,
            mime_type=mime,
            file_size=file_size
        )
        db.session.add(att)

    db.session.commit()

    payload = message_payload(message)
    notify_message_created(message, payload)

    return jsonify(message="File(s) sent successfully.", **payload), 201


# GET: Download attachment
@app.route("/api/attachments/<int:attachment_id>/download", methods=["GET"])
@login_required
def download_attachment(attachment_id):
    attachment = db.session.get(Attachment, attachment_id)
    if not attachment:
        return jsonify(error="Attachment not found."), 404

    msg = db.session.get(Message, attachment.message_id)
    if not msg or msg.is_deleted:
        return jsonify(error="Attachment is not available."), 404

    if not can_user_access_message(msg, current_user.id):
        return jsonify(error="Access denied."), 403

    file_path = os.path.join(UPLOAD_DIR, attachment.stored_filename)
    if not os.path.isfile(file_path):
        return jsonify(error="Attachment file missing on server."), 404

    return send_from_directory(
        UPLOAD_DIR,
        attachment.stored_filename,
        as_attachment=True,
        download_name=attachment.original_filename,
        mimetype=attachment.mime_type
    )


# GET: Preview attachment (inline for images & documents)
@app.route("/api/attachments/<int:attachment_id>/preview", methods=["GET"])
@login_required
def preview_attachment(attachment_id):
    attachment = db.session.get(Attachment, attachment_id)
    if not attachment:
        return jsonify(error="Attachment not found."), 404

    msg = db.session.get(Message, attachment.message_id)
    if not msg or msg.is_deleted:
        return jsonify(error="Attachment is not available."), 404

    if not can_user_access_message(msg, current_user.id):
        return jsonify(error="Access denied."), 403

    file_path = os.path.join(UPLOAD_DIR, attachment.stored_filename)
    if not os.path.isfile(file_path):
        return jsonify(error="Attachment file missing on server."), 404

    return send_from_directory(
        UPLOAD_DIR,
        attachment.stored_filename,
        as_attachment=False,
        mimetype=attachment.mime_type
    )


# ==========================================
# PHASE 5: USER PROFILES & PRESENCE ENDPOINTS
# ==========================================

@app.route("/api/profile/me", methods=["GET"])
@login_required
def get_my_profile():
    return jsonify(current_user.to_dict()), 200


@app.route("/api/profile/me", methods=["PATCH"])
@login_required
def update_my_profile():
    data = request.get_json(silent=True) or {}

    display_name = data.get("display_name")
    about = data.get("about")
    status_message = data.get("status_message")

    if display_name is not None:
        display_name = str(display_name).strip()
        if len(display_name) > 50:
            return jsonify(error="Display name cannot exceed 50 characters."), 400
        current_user.display_name = display_name

    if about is not None:
        about = str(about).strip()
        if len(about) > 250:
            return jsonify(error="About information cannot exceed 250 characters."), 400
        current_user.about = about

    status_changed = False
    if status_message is not None:
        status_message = str(status_message).strip()
        if len(status_message) > 100:
            return jsonify(error="Status message cannot exceed 100 characters."), 400
        current_user.status_message = status_message
        status_changed = True

    current_user.updated_at = datetime.utcnow()
    db.session.commit()

    profile_data = current_user.to_dict()

    socketio.emit("profile_updated", {
        "user_id": current_user.id,
        "username": current_user.username,
        "display_name": current_user.get_display_name(),
        "about": current_user.about or "",
        "status_message": current_user.status_message or "",
        "avatar_url": profile_data["avatar_url"]
    })

    if status_changed:
        socketio.emit("status_updated", {
            "user_id": current_user.id,
            "username": current_user.username,
            "status_message": current_user.status_message or ""
        })

    return jsonify(profile_data), 200


@app.route("/api/profile/me/status", methods=["PATCH"])
@login_required
def update_my_status():
    data = request.get_json(silent=True) or {}
    status_message = data.get("status_message")
    if status_message is not None:
        status_message = str(status_message).strip()
        if len(status_message) > 100:
            return jsonify(error="Status message cannot exceed 100 characters."), 400
        current_user.status_message = status_message
    else:
        current_user.status_message = ""

    current_user.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("status_updated", {
        "user_id": current_user.id,
        "username": current_user.username,
        "status_message": current_user.status_message
    })
    return jsonify(
        message="Status updated successfully.",
        status_message=current_user.status_message
    ), 200


@app.route("/api/profile/me/password", methods=["PATCH"])
@login_required
def change_my_password():
    data = request.get_json(silent=True) or {}
    current_password = data.get("current_password") or ""
    new_password = data.get("new_password") or ""
    confirm_password = data.get("confirm_password") or ""

    if not current_password:
        return jsonify(error="Current password is required."), 400
    if not current_user.check_password(current_password):
        return jsonify(error="Current password is incorrect."), 400
    if len(new_password) < 8:
        return jsonify(error="New password must contain at least 8 characters."), 400
    if new_password != confirm_password:
        return jsonify(error="New passwords do not match."), 400

    current_user.set_password(new_password)
    current_user.updated_at = datetime.utcnow()
    db.session.commit()
    return jsonify(message="Password changed successfully."), 200


@app.route("/api/profile/me/avatar", methods=["POST"])
@login_required
def upload_avatar():
    file = request.files.get("avatar") or request.files.get("file")
    if not file or not file.filename:
        return jsonify(error="No file uploaded."), 400

    filename = file.filename
    if ".." in filename or "/" in filename or "\\" in filename:
        return jsonify(error="Invalid filename."), 400

    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in ALLOWED_AVATAR_EXTENSIONS:
        return jsonify(error=f"Unsupported image format. Allowed formats: {', '.join(sorted(ALLOWED_AVATAR_EXTENSIONS))}"), 400

    file_bytes = file.read()
    if not file_bytes:
        return jsonify(error="Uploaded file is empty."), 400
    if len(file_bytes) > MAX_AVATAR_SIZE:
        return jsonify(error="Avatar image exceeds maximum size of 5 MB."), 400

    valid, err_msg = validate_file_content(file_bytes, ext)
    if not valid:
        return jsonify(error=err_msg or "Invalid image content."), 400

    # Remove old avatar from disk if exists
    if current_user.profile_picture:
        old_path = os.path.join(AVATAR_UPLOAD_DIR, current_user.profile_picture)
        if os.path.isfile(old_path):
            try:
                os.remove(old_path)
            except Exception:
                pass

    stored_filename = f"{uuid.uuid4().hex}.{ext}"
    stored_path = os.path.join(AVATAR_UPLOAD_DIR, stored_filename)
    with open(stored_path, "wb") as f:
        f.write(file_bytes)

    current_user.profile_picture = stored_filename
    current_user.updated_at = datetime.utcnow()
    db.session.commit()

    avatar_url = f"/api/users/{current_user.id}/avatar"
    socketio.emit("avatar_updated", {
        "user_id": current_user.id,
        "username": current_user.username,
        "avatar_url": avatar_url
    })

    return jsonify(
        message="Profile picture updated successfully.",
        avatar_url=avatar_url
    ), 200


@app.route("/api/profile/me/avatar", methods=["DELETE"])
@login_required
def remove_avatar():
    if current_user.profile_picture:
        old_path = os.path.join(AVATAR_UPLOAD_DIR, current_user.profile_picture)
        if os.path.isfile(old_path):
            try:
                os.remove(old_path)
            except Exception:
                pass
        current_user.profile_picture = None
        current_user.updated_at = datetime.utcnow()
        db.session.commit()

    socketio.emit("avatar_updated", {
        "user_id": current_user.id,
        "username": current_user.username,
        "avatar_url": None
    })

    return jsonify(message="Profile picture removed successfully."), 200


@app.route("/api/users/<int:user_id>/profile", methods=["GET"])
@login_required
def get_user_profile(user_id):
    user = db.session.get(User, user_id)
    if not user:
        return jsonify(error="User not found."), 404
    return jsonify(user.to_dict()), 200


@app.route("/api/users/<int:user_id>/profile", methods=["PATCH", "PUT", "POST", "DELETE"])
@login_required
def modify_user_profile_forbidden(user_id):
    if user_id != current_user.id:
        return jsonify(error="You cannot modify another user's profile."), 403
    return jsonify(error="Use /api/profile/me to modify your profile."), 400


@app.route("/api/users/<int:user_id>/avatar", methods=["GET"])
def get_user_avatar(user_id):
    user = db.session.get(User, user_id)
    if not user or not user.profile_picture:
        return jsonify(error="Profile picture not found."), 404

    file_path = os.path.join(AVATAR_UPLOAD_DIR, user.profile_picture)
    if not os.path.isfile(file_path):
        return jsonify(error="Avatar file missing on server."), 404

    ext = user.profile_picture.rsplit(".", 1)[-1].lower() if "." in user.profile_picture else ""
    mime = ALLOWED_EXTENSIONS.get(ext, "image/jpeg")
    return send_from_directory(
        AVATAR_UPLOAD_DIR,
        user.profile_picture,
        as_attachment=False,
        mimetype=mime
    )


# ==========================================
# PHASE 6: NOTIFICATIONS & CHAT EXPERIENCE
# ==========================================

@app.route("/api/notifications/preferences", methods=["GET"])
@login_required
def get_notification_preferences():
    pref = get_or_create_notification_preference(current_user.id)
    return jsonify(pref.to_notif_dict()), 200


@app.route("/api/notifications/preferences", methods=["PATCH"])
@login_required
def update_notification_preferences():
    pref = get_or_create_notification_preference(current_user.id)
    data = request.get_json(silent=True) or {}

    if "browser_notifications_enabled" in data:
        pref.browser_notifications_enabled = bool(data["browser_notifications_enabled"])
    if "sound_enabled" in data:
        pref.sound_enabled = bool(data["sound_enabled"])
    if "mute_all" in data:
        pref.mute_all = bool(data["mute_all"])
    if "show_message_preview" in data:
        pref.show_message_preview = bool(data["show_message_preview"])

    pref.updated_at = datetime.utcnow()
    db.session.commit()

    return jsonify(pref.to_notif_dict()), 200


@app.route("/api/messages/search", methods=["GET"])
@login_required
def search_messages():
    q = (request.args.get("q") or "").strip()
    if not q or len(q) < 1:
        return jsonify([]), 200

    try:
        limit = min(int(request.args.get("limit", 30)), 100)
    except (TypeError, ValueError):
        limit = 30

    user_group_ids = [m.group_id for m in GroupMember.query.filter_by(user_id=current_user.id).all()]

    if user_group_ids:
        group_search_cond = db.and_(
            Message.group_id.isnot(None),
            Message.group_id.in_(user_group_ids)
        )
    else:
        group_search_cond = db.false()

    search_filter = or_(
        db.and_(
            Message.group_id.is_(None),
            or_(Message.sender_id == current_user.id, Message.recipient_id == current_user.id)
        ),
        group_search_cond
    )

    results = (
        Message.query.filter(
            search_filter,
            Message.is_deleted.is_(False),
            Message.body.ilike(f"%{q}%")
        )
        .order_by(Message.created_at.desc())
        .limit(limit)
        .all()
    )

    output = []
    for m in results:
        sender = db.session.get(User, m.sender_id)
        sender_username = sender.username if sender else "User"
        sender_display_name = sender.get_display_name() if sender else sender_username

        if m.group_id:
            conv_type = "group"
            conv_id = m.group_id
            grp = db.session.get(ChatGroup, m.group_id)
            conv_name = grp.name if grp else "Group"
        else:
            conv_type = "user"
            partner_id = m.recipient_id if m.sender_id == current_user.id else m.sender_id
            conv_id = partner_id
            part = db.session.get(User, partner_id)
            conv_name = part.get_display_name() if part else (part.username if part else "User")

        output.append({
            "id": m.id,
            "body": m.body,
            "sender_id": m.sender_id,
            "sender_username": sender_username,
            "sender_display_name": sender_display_name,
            "conversation_type": conv_type,
            "conversation_id": conv_id,
            "conversation_name": conv_name,
            "timestamp": m.created_at.replace(tzinfo=timezone.utc).isoformat()
        })

    return jsonify(output), 200


@app.route("/api/conversations/preferences", methods=["GET"])
@login_required
def get_conversation_preferences():
    prefs = ConversationPreference.query.filter_by(user_id=current_user.id).all()
    pref_map = {f"{p.conversation_type}:{p.conversation_id}": p.to_conv_dict() for p in prefs}

    unread_counts = {}
    users = User.query.filter(User.id != current_user.id).all()
    for u in users:
        key = f"user:{u.id}"
        cnt = get_unread_count(current_user.id, "user", u.id)
        if cnt > 0:
            unread_counts[key] = cnt

    memberships = GroupMember.query.filter_by(user_id=current_user.id).all()
    for m in memberships:
        key = f"group:{m.group_id}"
        cnt = get_unread_count(current_user.id, "group", m.group_id)
        if cnt > 0:
            unread_counts[key] = cnt

    return jsonify({
        "preferences": pref_map,
        "unread_counts": unread_counts
    }), 200


@app.route("/api/conversations/archived", methods=["GET"])
@login_required
def get_archived_conversations():
    archived_prefs = ConversationPreference.query.filter_by(
        user_id=current_user.id, is_archived=True
    ).order_by(ConversationPreference.updated_at.desc()).all()

    items = []
    for p in archived_prefs:
        if p.conversation_type == "user":
            u = db.session.get(User, p.conversation_id)
            if not u:
                continue
            unread_cnt = get_unread_count(current_user.id, "user", u.id)
            items.append({
                "conversation_type": "user",
                "conversation_id": u.id,
                "name": u.username,
                "display_name": u.get_display_name(),
                "avatar_url": f"/api/users/{u.id}/avatar" if u.profile_picture else None,
                "unread_count": unread_cnt,
                "is_muted": bool(p.is_muted),
                "is_pinned": bool(p.is_pinned),
                "updated_at": p.updated_at.replace(tzinfo=timezone.utc).isoformat()
            })
        elif p.conversation_type == "group":
            g = db.session.get(ChatGroup, p.conversation_id)
            if not g or not is_group_member(g.id, current_user.id):
                continue
            unread_cnt = get_unread_count(current_user.id, "group", g.id)
            items.append({
                "conversation_type": "group",
                "conversation_id": g.id,
                "name": g.name,
                "display_name": g.name,
                "avatar_url": None,
                "unread_count": unread_cnt,
                "is_muted": bool(p.is_muted),
                "is_pinned": bool(p.is_pinned),
                "updated_at": p.updated_at.replace(tzinfo=timezone.utc).isoformat()
            })

    return jsonify(items), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/preferences", methods=["PATCH"])
@login_required
def update_conversation_preference(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    if conversation_type == "user":
        if not db.session.get(User, conversation_id) or conversation_id == current_user.id:
            return jsonify(error="User not found."), 404
    else:
        if not is_group_member(conversation_id, current_user.id):
            return jsonify(error="You are not a member of this group."), 403

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    data = request.get_json(silent=True) or {}

    if "is_pinned" in data:
        pref.is_pinned = bool(data["is_pinned"])
        if pref.is_pinned and not pref.pin_order:
            max_order = (
                db.session.query(db.func.max(ConversationPreference.pin_order))
                .filter_by(user_id=current_user.id, is_pinned=True)
                .scalar() or 0
            )
            pref.pin_order = max_order + 1
        elif not pref.is_pinned:
            pref.pin_order = 0

    if "pin_order" in data:
        try:
            pref.pin_order = int(data["pin_order"])
        except (TypeError, ValueError):
            pass

    if "is_archived" in data:
        pref.is_archived = bool(data["is_archived"])
        if pref.is_archived:
            pref.is_pinned = False

    if "is_muted" in data:
        pref.is_muted = bool(data["is_muted"])

    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/archive", methods=["POST"])
@login_required
def archive_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_archived = True
    pref.is_pinned = False
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation archived.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/unarchive", methods=["POST"])
@login_required
def unarchive_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_archived = False
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation unarchived.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/pin", methods=["POST"])
@login_required
def pin_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_pinned = True
    pref.is_archived = False
    max_order = (
        db.session.query(db.func.max(ConversationPreference.pin_order))
        .filter_by(user_id=current_user.id, is_pinned=True)
        .scalar() or 0
    )
    pref.pin_order = max_order + 1
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation pinned.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/unpin", methods=["POST"])
@login_required
def unpin_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_pinned = False
    pref.pin_order = 0
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation unpinned.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/mute", methods=["POST"])
@login_required
def mute_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_muted = True
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation muted.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/unmute", methods=["POST"])
@login_required
def unmute_conversation(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    pref = get_or_create_conversation_preference(current_user.id, conversation_type, conversation_id)
    pref.is_muted = False
    pref.updated_at = datetime.utcnow()
    db.session.commit()

    socketio.emit("conversation_preference_updated", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "preference": pref.to_conv_dict()
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation unmuted.", **pref.to_conv_dict()), 200


@app.route("/api/conversations/<conversation_type>/<int:conversation_id>/read", methods=["POST"])
@login_required
def mark_conversation_as_read(conversation_type, conversation_id):
    if conversation_type not in ["user", "group"]:
        return jsonify(error="Invalid conversation type."), 400

    if conversation_type == "user":
        messages = Message.query.filter_by(
            sender_id=conversation_id,
            recipient_id=current_user.id,
            is_read=False
        ).all()
        if messages:
            message_ids = [msg.id for msg in messages]
            for msg in messages:
                msg.is_read = True
            db.session.commit()
            socketio.emit("messages_read", {
                "message_ids": message_ids,
                "reader_id": current_user.id
            }, room=f"user:{conversation_id}")
    elif conversation_type == "group":
        max_id = db.session.query(db.func.max(Message.id)).filter_by(group_id=conversation_id).scalar() or 0
        pref = get_or_create_conversation_preference(current_user.id, "group", conversation_id)
        pref.last_read_message_id = max_id
        db.session.commit()

    socketio.emit("unread_update", {
        "conversation_type": conversation_type,
        "conversation_id": conversation_id,
        "unread_count": 0
    }, room=f"user:{current_user.id}")

    return jsonify(message="Conversation marked as read.", unread_count=0), 200


@socketio.on("connect")
def on_connect(auth=None):
    if not current_user.is_authenticated:
        return False
    uid = current_user.id
    was_online = bool(online_users.get(uid))
    online_users.setdefault(uid, set()).add(request.sid)
    join_room(f"user:{uid}")
    # Join all group rooms the user belongs to.
    memberships = GroupMember.query.filter_by(user_id=uid).all()
    for membership in memberships:
        join_room(f"group:{membership.group_id}")

    if not was_online:
        emit("user_online", {"user_id": uid, "username": current_user.username}, broadcast=True)
        emit("presence_update", {"user_id": uid, "online": True}, broadcast=True)


@socketio.on("disconnect")
def on_disconnect(reason=None):
    if not current_user.is_authenticated:
        return
    uid = current_user.id
    sessions = online_users.get(uid, set())
    sessions.discard(request.sid)
    if not sessions:
        online_users.pop(uid, None)
        user = db.session.get(User, uid)
        last_seen_iso = None
        if user:
            user.last_seen = datetime.utcnow()
            db.session.commit()
            last_seen_iso = user.last_seen.replace(tzinfo=timezone.utc).isoformat()
        else:
            last_seen_iso = datetime.now(timezone.utc).isoformat()

        socketio.emit("user_offline", {
            "user_id": uid,
            "username": current_user.username,
            "last_seen": last_seen_iso
        })
        socketio.emit("presence_update", {
            "user_id": uid,
            "online": False,
            "last_seen": last_seen_iso
        })


@socketio.on("send_private")
def send_private(data):
    if not current_user.is_authenticated:
        return
    try:
        recipient_id = int(data.get("recipient_id"))
    except (TypeError, ValueError):
        emit("chat_error", {"message": "Invalid recipient."})
        return
    body = (data.get("body") or "").strip()
    recipient = db.session.get(User, recipient_id)
    if not recipient or recipient_id == current_user.id or not body or len(body) > 4000:
        emit("chat_error", {"message": "Message is empty or invalid."})
        return

    reply_id = None
    raw_reply_to = data.get("reply_to_id")
    if raw_reply_to:
        try:
            candidate_id = int(raw_reply_to)
            orig_msg = db.session.get(Message, candidate_id)
            if orig_msg and can_user_access_message(orig_msg, current_user.id):
                if not orig_msg.group_id and (
                    (orig_msg.sender_id == current_user.id and orig_msg.recipient_id == recipient_id) or
                    (orig_msg.sender_id == recipient_id and orig_msg.recipient_id == current_user.id)
                ):
                    reply_id = candidate_id
        except (TypeError, ValueError):
            reply_id = None

    message = Message(sender_id=current_user.id, recipient_id=recipient_id, body=body, reply_to_id=reply_id)
    db.session.add(message)
    db.session.commit()
    payload = message_payload(message)
    notify_message_created(message, payload)


@socketio.on("mark_read")
def mark_read(data):
    if not current_user.is_authenticated:
        return

    data = data or {}
    group_id = data.get("group_id")
    sender_id = data.get("sender_id") or data.get("user_id")

    if group_id:
        try:
            gid = int(group_id)
        except (TypeError, ValueError):
            return
        if not is_group_member(gid, current_user.id):
            return
        max_id = db.session.query(db.func.max(Message.id)).filter_by(group_id=gid).scalar() or 0
        pref = get_or_create_conversation_preference(current_user.id, "group", gid)
        pref.last_read_message_id = max_id
        db.session.commit()
        socketio.emit("unread_update", {
            "conversation_type": "group",
            "conversation_id": gid,
            "unread_count": 0
        }, room=f"user:{current_user.id}")
        return

    if sender_id:
        try:
            sid = int(sender_id)
        except (TypeError, ValueError):
            return

        if sid == current_user.id:
            return

        messages = Message.query.filter_by(
            sender_id=sid,
            recipient_id=current_user.id,
            is_read=False
        ).all()

        if messages:
            message_ids = [msg.id for msg in messages]
            for msg in messages:
                msg.is_read = True
            db.session.commit()
            socketio.emit(
                "messages_read",
                {
                    "message_ids": message_ids,
                    "reader_id": current_user.id
                },
                room=f"user:{sid}"
            )

        socketio.emit("unread_update", {
            "conversation_type": "user",
            "conversation_id": sid,
            "unread_count": 0
        }, room=f"user:{current_user.id}")


@socketio.on("send_group")
def send_group(data):
    if not current_user.is_authenticated:
        return

    try:
        group_id = int(data.get("group_id"))
    except (TypeError, ValueError):
        emit("chat_error", {"message": "Invalid group."})
        return

    body = (data.get("body") or "").strip()

    if not is_group_member(group_id, current_user.id):
        emit("chat_error", {"message": "You are not a member of this group."})
        return

    if not body or len(body) > 4000:
        emit("chat_error", {"message": "Message is empty or too long."})
        return

    reply_id = None
    raw_reply_to = data.get("reply_to_id")
    if raw_reply_to:
        try:
            candidate_id = int(raw_reply_to)
            orig_msg = db.session.get(Message, candidate_id)
            if orig_msg and orig_msg.group_id == group_id:
                reply_id = candidate_id
        except (TypeError, ValueError):
            reply_id = None

    # Save message in MySQL
    message = Message(
        sender_id=current_user.id,
        group_id=group_id,
        body=body,
        reply_to_id=reply_id
    )

    db.session.add(message)
    db.session.commit()

    payload = message_payload(message)
    notify_message_created(message, payload)
        
        
def send_typing_status(data, typing):
    if not current_user.is_authenticated:
        return

    data = data or {}
    kind = data.get("kind") or ("group" if "group_id" in data else "user")
    raw_id = data.get("id") or data.get("recipient_id") or data.get("group_id")
    try:
        target_id = int(raw_id)
    except (TypeError, ValueError):
        return

    payload = {
        "sender_id": current_user.id,
        "sender": current_user.username,
        "kind": kind,
        "id": target_id,
        "typing": typing,
        "is_typing": typing
    }

    if kind == "user":
        recipient_id = target_id
        if recipient_id == current_user.id:
            return

        if not db.session.get(User, recipient_id):
            return

        socketio.emit(
            "typing_status",
            payload,
            room=f"user:{recipient_id}"
        )

    elif kind == "group":
        group_id = target_id
        if not is_group_member(group_id, current_user.id):
            return

        members = GroupMember.query.filter_by(
            group_id=group_id
        ).all()

        for member in members:
            if member.user_id != current_user.id:
                socketio.emit(
                    "typing_status",
                    payload,
                    room=f"user:{member.user_id}"
                )


@socketio.on("typing")
def on_typing(data):
    send_typing_status(data, True)


@socketio.on("stop_typing")
def on_stop_typing(data):
    send_typing_status(data, False)


@app.route("/health")
def health():
    return jsonify(status="ok")


def init_db_and_migrate():
    db.create_all()
    try:
        from sqlalchemy import inspect, text
        insp = inspect(db.engine)
        tables = insp.get_table_names()
        if "user" in tables:
            user_cols = [c["name"] for c in insp.get_columns("user")]
            with db.engine.connect() as conn:
                if "display_name" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN display_name VARCHAR(50) NULL"))
                if "profile_picture" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN profile_picture VARCHAR(255) NULL"))
                if "about" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN about VARCHAR(250) NULL DEFAULT ''"))
                if "status_message" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN status_message VARCHAR(100) NULL DEFAULT ''"))
                if "last_seen" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN last_seen DATETIME NULL"))
                if "updated_at" not in user_cols:
                    conn.execute(text("ALTER TABLE user ADD COLUMN updated_at DATETIME NULL"))
                conn.commit()

        if "group_member" in tables:
            cols = [c["name"] for c in insp.get_columns("group_member")]
            if "is_admin" not in cols:
                with db.engine.connect() as conn:
                    conn.execute(text("ALTER TABLE group_member ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE"))
                    conn.commit()

            # Ensure every existing group has at least one admin
            groups = ChatGroup.query.all()
            for g in groups:
                has_admin = GroupMember.query.filter_by(group_id=g.id, is_admin=True).first()
                if not has_admin:
                    creator_member = GroupMember.query.filter_by(group_id=g.id, user_id=g.created_by).first()
                    if creator_member:
                        creator_member.is_admin = True
                    else:
                        first_member = GroupMember.query.filter_by(group_id=g.id).first()
                        if first_member:
                            first_member.is_admin = True
            db.session.commit()

        if "message" in tables:
            msg_cols = [c["name"] for c in insp.get_columns("message")]
            with db.engine.connect() as conn:
                try:
                    conn.execute(text("ALTER TABLE message MODIFY COLUMN body VARCHAR(4000) NULL DEFAULT ''"))
                except Exception:
                    pass
                if "is_edited" not in msg_cols:
                    conn.execute(text("ALTER TABLE message ADD COLUMN is_edited BOOLEAN NOT NULL DEFAULT FALSE"))
                if "edited_at" not in msg_cols:
                    conn.execute(text("ALTER TABLE message ADD COLUMN edited_at DATETIME NULL"))
                if "is_deleted" not in msg_cols:
                    conn.execute(text("ALTER TABLE message ADD COLUMN is_deleted BOOLEAN NOT NULL DEFAULT FALSE"))
                if "deleted_at" not in msg_cols:
                    conn.execute(text("ALTER TABLE message ADD COLUMN deleted_at DATETIME NULL"))
                if "reply_to_id" not in msg_cols:
                    conn.execute(text("ALTER TABLE message ADD COLUMN reply_to_id INTEGER NULL"))
                    try:
                        conn.execute(text("ALTER TABLE message ADD CONSTRAINT fk_message_reply FOREIGN KEY (reply_to_id) REFERENCES message(id) ON DELETE SET NULL"))
                    except Exception:
                        pass
                conn.commit()

        if "message_reaction" not in tables:
            with db.engine.connect() as conn:
                conn.execute(text("""
                    CREATE TABLE message_reaction (
                        id INTEGER AUTO_INCREMENT PRIMARY KEY,
                        message_id INTEGER NOT NULL,
                        user_id INTEGER NOT NULL,
                        emoji VARCHAR(16) NOT NULL,
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        CONSTRAINT fk_reaction_message FOREIGN KEY (message_id) REFERENCES message(id) ON DELETE CASCADE,
                        CONSTRAINT fk_reaction_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
                        CONSTRAINT uq_message_user_reaction UNIQUE (message_id, user_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """))
                conn.commit()

        if "attachment" not in tables:
            with db.engine.connect() as conn:
                conn.execute(text("""
                    CREATE TABLE attachment (
                        id INTEGER AUTO_INCREMENT PRIMARY KEY,
                        message_id INTEGER NOT NULL,
                        original_filename VARCHAR(255) NOT NULL,
                        stored_filename VARCHAR(255) NOT NULL,
                        mime_type VARCHAR(128) NOT NULL,
                        file_size INTEGER NOT NULL,
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        CONSTRAINT fk_attachment_message FOREIGN KEY (message_id) REFERENCES message(id) ON DELETE CASCADE,
                        CONSTRAINT uq_attachment_stored UNIQUE (stored_filename)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """))
                conn.commit()

        if "conversation_preference" not in tables:
            with db.engine.connect() as conn:
                conn.execute(text("""
                    CREATE TABLE conversation_preference (
                        id INTEGER AUTO_INCREMENT PRIMARY KEY,
                        user_id INTEGER NOT NULL,
                        conversation_type VARCHAR(10) NOT NULL,
                        conversation_id INTEGER NOT NULL,
                        is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
                        pin_order INTEGER NOT NULL DEFAULT 0,
                        is_archived BOOLEAN NOT NULL DEFAULT FALSE,
                        is_muted BOOLEAN NOT NULL DEFAULT FALSE,
                        last_read_message_id INTEGER NOT NULL DEFAULT 0,
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                        CONSTRAINT fk_conv_pref_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
                        CONSTRAINT uq_user_conv_pref UNIQUE (user_id, conversation_type, conversation_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """))
                conn.commit()

        if "notification_preference" not in tables:
            with db.engine.connect() as conn:
                conn.execute(text("""
                    CREATE TABLE notification_preference (
                        id INTEGER AUTO_INCREMENT PRIMARY KEY,
                        user_id INTEGER NOT NULL,
                        browser_notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                        sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                        mute_all BOOLEAN NOT NULL DEFAULT FALSE,
                        show_message_preview BOOLEAN NOT NULL DEFAULT TRUE,
                        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                        CONSTRAINT fk_notif_pref_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
                        CONSTRAINT uq_user_notif_pref UNIQUE (user_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """))
                conn.commit()
    except Exception as e:
        app.logger.error(f"Migration error: {e}")


with app.app_context():
    init_db_and_migrate()


if __name__ == "__main__":
    socketio.run(app, host="127.0.0.1", port=5000, debug=True)
