# PulseChat — Real-Time Chat Application

A beginner-friendly real-time messaging project built with JavaScript, Python Flask, Flask-SocketIO and MySQL.

## Features

- User registration and login with hashed passwords
- One-to-one messages
- Group creation and group messages
- Online/offline presence updates
- Message timestamps
- Latest 100 messages loaded from message history
- Responsive chat interface

## Requirements

- Python 3.10+
- MySQL Server 8+
- A modern browser
- Internet connection for the Socket.IO and Google Fonts CDN assets

## 1. Create the MySQL database

Open MySQL Workbench or the MySQL command line and run:

```sql
CREATE DATABASE realtime_chat
CHARACTER SET utf8mb4
COLLATE utf8mb4_unicode_ci;
```

The application creates its tables automatically on first startup.

## 2. Set up the project

Open a terminal in this project folder.

Windows:

```powershell
py -m venv .venv
.venv\\Scripts\\activate
pip install -r requirements.txt
copy .env.example .env
```

Edit `.env` and replace `YOUR_MYSQL_PASSWORD` with your MySQL password.
If your MySQL root account has no password, use an empty password in the URL:
`mysql+pymysql://root:@localhost/realtime_chat`

Linux/macOS:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

## 3. Run

```bash
python app.py
```

Open http://127.0.0.1:5000

Create two accounts to test one-to-one chat. Use a private/incognito browser window or a second browser for the second account. Create a group and select members to test group chat.

## Project structure

```text
realtime_chat_app/
├── app.py
├── requirements.txt
├── .env.example
├── README.md
├── templates/
│   ├── auth.html
│   └── chat.html
└── static/
    ├── css/style.css
    └── js/chat.js
```

## How it works

1. Flask handles registration, login, group creation and message history.
2. Flask-Login keeps the user's authenticated session.
3. Passwords are stored as secure password hashes, never as plain text.
4. Flask-SocketIO sends new messages instantly to the relevant user or group room.
5. SQLAlchemy stores users, groups, group membership and messages in MySQL.
6. The browser receives presence events and updates the contact list.

## Important notes before deployment

- Change `SECRET_KEY` to a long random value and keep `.env` private.
- Set `debug=False` in production and run behind a production WSGI/ASGI setup that supports WebSockets.
- Use HTTPS/WSS in production.
- This starter tracks online sessions in process memory. Use Redis-backed presence and a Socket.IO message queue when deploying multiple workers/servers.
- The current history endpoint returns the latest 100 messages. Add pagination for large conversations.
- This is not end-to-end encrypted. Do not describe it as a secure E2E messenger without implementing and reviewing client-side key management and encryption.
- Add CSRF protection, rate limits, account recovery, moderation and automated tests before public launch.
