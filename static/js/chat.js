(() => {
  const socket = io();
  const currentUserId = Number(document.body.dataset.userId);
  const currentUsername = document.body.dataset.username;
  const messagesEl = document.getElementById("messages");
  const input = document.getElementById("message-input");
  const sendButton = document.getElementById("send-button");
  const form = document.getElementById("message-form");
  const title = document.getElementById("chat-title");
  const subtitle = document.getElementById("chat-subtitle");
  const headerAvatar = document.getElementById("header-avatar");
  const toast = document.getElementById("toast");

  // Typing indicator
  const typingIndicator = document.getElementById("typing-indicator");
  const typingText = document.getElementById("typing-text");

  // Group members
  const groupInfoButton = document.getElementById("group-info-button");

  // Phase 3: Supported reactions & composer controls
  const SUPPORTED_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const replyPreviewBar = document.getElementById("reply-preview-bar");
  const replyTargetSender = document.getElementById("reply-target-sender");
  const replyTargetText = document.getElementById("reply-target-text");
  const cancelReplyBtn = document.getElementById("cancel-reply-btn");
  const editPreviewBar = document.getElementById("edit-preview-bar");
  const editTargetText = document.getElementById("edit-target-text");
  const cancelEditBtn = document.getElementById("cancel-edit-btn");

  // Phase 4: Attachment & Lightbox controls
  const attachButton = document.getElementById("attach-button");
  const fileInput = document.getElementById("file-input");
  const filePreviewBar = document.getElementById("file-preview-bar");
  const fileChipsContainer = document.getElementById("file-chips-container");
  const fileCount = document.getElementById("file-count");
  const cancelFilesBtn = document.getElementById("cancel-files-btn");
  const lightboxDialog = document.getElementById("lightbox-dialog");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxFilename = document.getElementById("lightbox-filename");
  const lightboxDownloadLink = document.getElementById("lightbox-download-link");
  const closeLightboxBtn = document.getElementById("close-lightbox");

  let active = null;
  let typingTimer = null;
  let currentReplyTo = null; // { id, sender, body }
  let currentEditingMessage = null; // { id, body }
  let activeMenu = null;
  let activePicker = null;
  let selectedFiles = [];
  const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
  const ALLOWED_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "pdf", "doc", "docx", "txt", "xls", "xlsx", "ppt", "pptx"]);

  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  }

  function getDocIcon(filename) {
    const ext = filename && filename.includes(".") ? filename.split(".").pop().toLowerCase() : "";
    if (ext === "pdf") return "📕";
    if (["doc", "docx"].includes(ext)) return "📄";
    if (["xls", "xlsx"].includes(ext)) return "📊";
    if (["ppt", "pptx"].includes(ext)) return "📽️";
    if (ext === "txt") return "📝";
    return "📁";
  }

  function updateSendButtonState() {
    if (!sendButton) return;
    if (!active) {
      sendButton.disabled = true;
      return;
    }
    const hasText = Boolean(input && input.value.trim());
    const hasFiles = selectedFiles.length > 0;
    sendButton.disabled = !(hasText || hasFiles);
  }

  function syncComposerPanels() {
    if (replyPreviewBar) {
      replyPreviewBar.hidden = !(active && currentReplyTo);
      if (!currentReplyTo) {
        if (replyTargetSender) replyTargetSender.textContent = "";
        if (replyTargetText) replyTargetText.textContent = "";
      }
    }
    if (editPreviewBar) {
      editPreviewBar.hidden = !(active && currentEditingMessage);
      if (!currentEditingMessage && editTargetText) {
        editTargetText.textContent = "";
      }
    }
    if (filePreviewBar) {
      filePreviewBar.hidden = !(active && selectedFiles && selectedFiles.length > 0);
    }
  }

  function updateSelectedFilesUI() {
    if (!fileChipsContainer || !filePreviewBar) return;
    fileChipsContainer.innerHTML = "";
    if (fileCount) fileCount.textContent = selectedFiles.length;

    if (!active || !selectedFiles.length) {
      filePreviewBar.hidden = true;
      updateSendButtonState();
      return;
    }

    filePreviewBar.hidden = false;
    updateSendButtonState();

    selectedFiles.forEach((file, index) => {
      const chip = document.createElement("div");
      chip.className = "file-chip";

      const iconSpan = document.createElement("span");
      const ext = file.name.split(".").pop().toLowerCase();
      iconSpan.textContent = ["jpg", "jpeg", "png", "gif", "webp"].includes(ext) ? "🖼️" : getDocIcon(file.name);

      const nameSpan = document.createElement("span");
      nameSpan.className = "file-chip-name";
      nameSpan.textContent = file.name;

      const sizeSpan = document.createElement("span");
      sizeSpan.className = "file-chip-size";
      sizeSpan.textContent = formatFileSize(file.size);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "file-chip-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "Remove file";
      removeBtn.addEventListener("click", () => {
        selectedFiles.splice(index, 1);
        updateSelectedFilesUI();
      });

      chip.append(iconSpan, nameSpan, sizeSpan, removeBtn);
      fileChipsContainer.appendChild(chip);
    });
  }

  function clearSelectedFiles() {
    selectedFiles = [];
    if (fileInput) fileInput.value = "";
    updateSelectedFilesUI();
  }

  if (attachButton && fileInput) {
    attachButton.addEventListener("click", () => {
      if (!active) return;
      fileInput.click();
    });

    fileInput.addEventListener("change", () => {
      if (!active) {
        fileInput.value = "";
        clearSelectedFiles();
        return;
      }
      if (!fileInput.files || !fileInput.files.length) return;
      Array.from(fileInput.files).forEach(file => {
        if (file.size > MAX_FILE_SIZE) {
          showToast(`"${file.name}" exceeds maximum allowed size of 10 MB.`);
          return;
        }
        const ext = file.name.split(".").pop().toLowerCase();
        if (!ALLOWED_EXTS.has(ext)) {
          showToast(`"${file.name}" has an unsupported file extension.`);
          return;
        }
        if (selectedFiles.some(f => f.name === file.name && f.size === file.size)) {
          return;
        }
        selectedFiles.push(file);
      });
      fileInput.value = "";
      updateSelectedFilesUI();
    });
  }

  if (cancelFilesBtn) {
    cancelFilesBtn.addEventListener("click", clearSelectedFiles);
  }

  function openLightbox(previewUrl, filename, downloadUrl) {
    if (!lightboxDialog || !lightboxImg) return;
    lightboxImg.src = previewUrl;
    if (lightboxFilename) lightboxFilename.textContent = filename || "Image Preview";
    if (lightboxDownloadLink) {
      lightboxDownloadLink.href = downloadUrl || previewUrl;
      lightboxDownloadLink.download = filename || "image";
    }
    lightboxDialog.showModal();
  }

  function closeLightbox() {
    if (lightboxDialog && lightboxDialog.open) {
      lightboxDialog.close();
      if (lightboxImg) lightboxImg.src = "";
    }
  }

  if (closeLightboxBtn) closeLightboxBtn.addEventListener("click", closeLightbox);
  if (lightboxDialog) {
    lightboxDialog.addEventListener("click", (e) => {
      if (e.target === lightboxDialog) closeLightbox();
    });
  }

  function setReplyTo(message) {
    if (!active || !message) return;
    cancelEdit();
    currentReplyTo = {
      id: message.id,
      sender: message.sender,
      body: message.is_deleted ? "This message was deleted" : (message.body || "")
    };
    if (replyTargetSender) replyTargetSender.textContent = currentReplyTo.sender;
    if (replyTargetText) replyTargetText.textContent = currentReplyTo.body;
    if (replyPreviewBar) replyPreviewBar.hidden = false;
    input.focus();
  }

  function cancelReply() {
    currentReplyTo = null;
    if (replyTargetSender) replyTargetSender.textContent = "";
    if (replyTargetText) replyTargetText.textContent = "";
    if (replyPreviewBar) replyPreviewBar.hidden = true;
  }

  function setEditMessage(message) {
    if (!active || !message || message.is_deleted) return;
    cancelReply();
    currentEditingMessage = {
      id: message.id,
      body: message.body || ""
    };
    if (editTargetText) editTargetText.textContent = currentEditingMessage.body;
    if (editPreviewBar) editPreviewBar.hidden = false;
    input.value = currentEditingMessage.body;
    updateSendButtonState();
    input.focus();
  }

  function cancelEdit() {
    currentEditingMessage = null;
    if (editTargetText) editTargetText.textContent = "";
    if (editPreviewBar) editPreviewBar.hidden = true;
    input.value = "";
    updateSendButtonState();
  }

  if (cancelReplyBtn) cancelReplyBtn.addEventListener("click", cancelReply);
  if (cancelEditBtn) cancelEditBtn.addEventListener("click", cancelEdit);

  // Ensure all composer banners start clean and hidden when no conversation is active
  syncComposerPanels();

  function closeAllMenus() {
    if (activeMenu) {
      activeMenu.remove();
      activeMenu = null;
    }
    if (activePicker) {
      activePicker.remove();
      activePicker = null;
    }
    document.querySelectorAll(".message-actions-btn.active").forEach(b => b.classList.remove("active"));
  }

  document.addEventListener("click", event => {
    if (!event.target.closest(".message-menu-dropdown") &&
        !event.target.closest(".reaction-picker-bar") &&
        !event.target.closest(".message-actions-btn")) {
      closeAllMenus();
    }
  });

  async function addOrChangeReaction(messageId, emoji) {
    try {
      const res = await fetch(`/api/messages/${messageId}/reactions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji })
      });
      const data = await res.json();
      if (!res.ok) {
        if (!data.duplicate) {
          showToast(data.error || "Could not add reaction.");
        }
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  async function removeReaction(messageId) {
    try {
      const res = await fetch(`/api/messages/${messageId}/reactions`, {
        method: "DELETE"
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not remove reaction.");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  async function deleteMessage(messageId) {
    if (!confirm("Are you sure you want to delete this message?")) return;
    try {
      const res = await fetch(`/api/messages/${messageId}`, {
        method: "DELETE"
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not delete message.");
      } else {
        showToast("Message deleted.");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderReactions(container, messageId, reactions) {
    container.innerHTML = "";
    if (!reactions || !reactions.length) return;

    reactions.forEach(r => {
      const pill = document.createElement("button");
      pill.type = "button";
      const hasReacted = r.users && r.users.includes(currentUserId);
      pill.className = "reaction-pill" + (hasReacted ? " active" : "");
      pill.title = r.usernames && r.usernames.length ? r.usernames.join(", ") : "";
      pill.dataset.emoji = r.emoji;

      const emojiSpan = document.createElement("span");
      emojiSpan.className = "reaction-emoji";
      emojiSpan.textContent = r.emoji;

      const countSpan = document.createElement("span");
      countSpan.className = "reaction-count";
      countSpan.textContent = r.count;

      pill.append(emojiSpan, countSpan);

      pill.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (hasReacted) {
          await removeReaction(messageId);
        } else {
          await addOrChangeReaction(messageId, r.emoji);
        }
      });

      container.appendChild(pill);
    });
  }

  function openActionsMenu(triggerBtn, wrapper, message) {
    const wasOpen = activeMenu && activeMenu.dataset.messageId === String(message.id);
    closeAllMenus();
    if (wasOpen) return;

    triggerBtn.classList.add("active");
    const menu = document.createElement("div");
    menu.className = "message-menu-dropdown";
    menu.dataset.messageId = message.id;

    const isMine = Number(message.sender_id) === currentUserId;

    // Reply
    const replyItem = document.createElement("button");
    replyItem.type = "button";
    replyItem.className = "menu-item";
    replyItem.innerHTML = "<span>↩</span> Reply";
    replyItem.addEventListener("click", () => {
      closeAllMenus();
      setReplyTo(message);
    });
    menu.appendChild(replyItem);

    // React
    if (!message.is_deleted) {
      const reactItem = document.createElement("button");
      reactItem.type = "button";
      reactItem.className = "menu-item";
      reactItem.innerHTML = "<span>😊</span> React";
      reactItem.addEventListener("click", (e) => {
        e.stopPropagation();
        closeAllMenus();
        openReactionPicker(wrapper, message.id);
      });
      menu.appendChild(reactItem);
    }

    // Edit and Delete (only own non-deleted messages)
    if (isMine && !message.is_deleted) {
      const editItem = document.createElement("button");
      editItem.type = "button";
      editItem.className = "menu-item";
      editItem.innerHTML = "<span>✏️</span> Edit";
      editItem.addEventListener("click", () => {
        closeAllMenus();
        setEditMessage(message);
      });
      menu.appendChild(editItem);

      const deleteItem = document.createElement("button");
      deleteItem.type = "button";
      deleteItem.className = "menu-item danger";
      deleteItem.innerHTML = "<span>🗑️</span> Delete";
      deleteItem.addEventListener("click", () => {
        closeAllMenus();
        deleteMessage(message.id);
      });
      menu.appendChild(deleteItem);
    }

    wrapper.appendChild(menu);
    activeMenu = menu;
  }

  function openReactionPicker(wrapper, messageId) {
    closeAllMenus();
    const picker = document.createElement("div");
    picker.className = "reaction-picker-bar";
    picker.dataset.messageId = messageId;

    SUPPORTED_REACTIONS.forEach(emoji => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "reaction-btn";
      btn.textContent = emoji;
      btn.title = emoji;
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        closeAllMenus();
        await addOrChangeReaction(messageId, emoji);
      });
      picker.appendChild(btn);
    });

    wrapper.appendChild(picker);
    activePicker = picker;
  }


  function showTypingStatus(username, isTyping) {
    if (!typingIndicator || !typingText) return;

    if (isTyping) {
      typingText.textContent = `${username} is typing`;
      typingIndicator.hidden = false;
    } else {
      typingIndicator.hidden = true;
      typingText.textContent = "";
    }
  }


  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("visible");
    setTimeout(() => toast.classList.remove("visible"), 2800);
  }

  function formatTime(value) {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
  }

  function updateMessageRow(row, message) {
    const isDeleted = Boolean(message.is_deleted);
    const body = row.querySelector(".message-body");
    if (body) {
      body.className = "message-body" + (isDeleted ? " deleted" : "");
      if (isDeleted) {
        body.innerHTML = '<span class="deleted-icon">🚫</span> <em>This message was deleted</em>';
      } else {
        body.textContent = message.body || "";
      }
    }

    if (isDeleted) {
      const imgGrid = row.querySelector(".message-images-grid");
      if (imgGrid) imgGrid.remove();
      const docList = row.querySelector(".message-documents-list");
      if (docList) docList.remove();
    }

    const editedTag = row.querySelector(".edited-tag");
    if (editedTag) {
      editedTag.hidden = !message.is_edited || isDeleted;
    }

    const reactionsCont = row.querySelector(".message-reactions");
    if (reactionsCont) {
      if (isDeleted) {
        reactionsCont.innerHTML = "";
      } else if (message.reactions) {
        renderReactions(reactionsCont, message.id, message.reactions);
      }
    }
  }

  function addMessage(message) {
    if (!active) return;
    const belongs = active.kind === "group"
      ? Number(message.group_id) === active.id
      : !message.group_id && (
        (Number(message.sender_id) === currentUserId && Number(message.recipient_id) === active.id) ||
        (Number(message.sender_id) === active.id && Number(message.recipient_id) === currentUserId)
      );
    if (!belongs) return;

    let row = messagesEl.querySelector(`[data-message-id="${message.id}"]`);
    if (row) {
      updateMessageRow(row, message);
      return;
    }

    const welcome = messagesEl.querySelector(".welcome");
    if (welcome) welcome.remove();

    const isMine = Number(message.sender_id) === currentUserId;
    row = document.createElement("div");
    row.className = "message-row " + (isMine ? "mine" : "theirs");
    row.dataset.messageId = message.id;
    row.dataset.senderId = message.sender_id;

    const wrapper = document.createElement("div");
    wrapper.className = "message-bubble-wrapper";

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";

    if (active.kind === "group" && !isMine) {
      const sender = document.createElement("div");
      sender.className = "message-sender";
      sender.dataset.userId = message.sender_id;
      sender.textContent = message.sender_display_name || message.sender;
      sender.style.cursor = "pointer";
      sender.title = "View profile";
      sender.addEventListener("click", () => openUserProfilePopup(Number(message.sender_id)));
      bubble.appendChild(sender);
    }

    // Quoted Reply Preview
    if (message.reply_to) {
      const quoted = document.createElement("div");
      quoted.className = "quoted-reply-preview";
      quoted.dataset.replyId = message.reply_to.id;

      const qSender = document.createElement("div");
      qSender.className = "quoted-sender";
      qSender.textContent = message.reply_to.sender;

      const qBody = document.createElement("div");
      qBody.className = "quoted-body" + (message.reply_to.is_deleted ? " deleted" : "");
      qBody.textContent = message.reply_to.is_deleted ? "This message was deleted" : message.reply_to.body;

      quoted.append(qSender, qBody);

      quoted.addEventListener("click", () => {
        const targetRow = messagesEl.querySelector(`[data-message-id="${message.reply_to.id}"]`);
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
          targetRow.classList.remove("highlighted");
          void targetRow.offsetWidth;
          targetRow.classList.add("highlighted");
          setTimeout(() => targetRow.classList.remove("highlighted"), 1500);
        } else {
          showToast("Original message not found in visible history.");
        }
      });

      bubble.appendChild(quoted);
    }

    // Attachments (Images & Documents)
    if (!message.is_deleted && message.attachments && message.attachments.length) {
      const imageAtts = message.attachments.filter(a => a.is_image);
      const docAtts = message.attachments.filter(a => !a.is_image);

      if (imageAtts.length) {
        const imgGrid = document.createElement("div");
        imgGrid.className = "message-images-grid";
        imageAtts.forEach(img => {
          const wrap = document.createElement("div");
          wrap.className = "image-thumbnail-wrap";
          const thumb = document.createElement("img");
          thumb.src = img.preview_url;
          thumb.alt = img.original_filename;
          thumb.className = "chat-image-thumbnail";
          thumb.loading = "lazy";
          wrap.appendChild(thumb);
          wrap.addEventListener("click", () => {
            openLightbox(img.preview_url, img.original_filename, img.download_url);
          });
          imgGrid.appendChild(wrap);
        });
        bubble.appendChild(imgGrid);
      }

      if (docAtts.length) {
        const docList = document.createElement("div");
        docList.className = "message-documents-list";
        docAtts.forEach(doc => {
          const card = document.createElement("a");
          card.href = doc.download_url;
          card.className = "document-card";
          card.download = doc.original_filename;
          card.title = `Download ${doc.original_filename}`;

          const iconSpan = document.createElement("span");
          iconSpan.className = "doc-icon";
          iconSpan.textContent = getDocIcon(doc.original_filename);

          const infoDiv = document.createElement("div");
          infoDiv.className = "doc-info";

          const nameSpan = document.createElement("span");
          nameSpan.className = "doc-name";
          nameSpan.textContent = doc.original_filename;

          const sizeSpan = document.createElement("span");
          sizeSpan.className = "doc-size";
          sizeSpan.textContent = formatFileSize(doc.file_size);

          infoDiv.append(nameSpan, sizeSpan);

          const dlSpan = document.createElement("span");
          dlSpan.className = "doc-download-btn";
          dlSpan.textContent = "⬇️";

          card.append(iconSpan, infoDiv, dlSpan);
          docList.appendChild(card);
        });
        bubble.appendChild(docList);
      }
    }

    // Body (display if has text, or if deleted, or if message has no attachments)
    const hasAttachments = Boolean(message.attachments && message.attachments.length);
    const hasText = Boolean(message.body && message.body.trim().length);

    if (message.is_deleted || hasText || !hasAttachments) {
      const body = document.createElement("div");
      body.className = "message-body" + (message.is_deleted ? " deleted" : "");
      if (message.is_deleted) {
        body.innerHTML = '<span class="deleted-icon">🚫</span> <em>This message was deleted</em>';
      } else {
        body.textContent = message.body || "";
      }
      bubble.appendChild(body);
    }

    // Reactions
    const reactionsCont = document.createElement("div");
    reactionsCont.className = "message-reactions";
    if (!message.is_deleted && message.reactions) {
      renderReactions(reactionsCont, message.id, message.reactions);
    }
    bubble.appendChild(reactionsCont);

    // Footer
    const footer = document.createElement("div");
    footer.className = "message-footer";

    const editedTag = document.createElement("span");
    editedTag.className = "edited-tag";
    editedTag.textContent = "edited";
    editedTag.hidden = !message.is_edited || Boolean(message.is_deleted);
    footer.appendChild(editedTag);

    const time = document.createElement("time");
    time.className = "message-time";
    time.textContent = formatTime(message.timestamp);
    footer.appendChild(time);

    if (isMine && active.kind === "user") {
      const status = document.createElement("span");
      status.className = "message-status" + (message.is_read ? " read" : "");
      status.textContent = message.is_read ? "✓✓" : "✓";
      footer.appendChild(status);
    }

    bubble.appendChild(footer);
    wrapper.appendChild(bubble);

    // Actions button
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "message-actions-btn";
    actionBtn.innerHTML = "⋮";
    actionBtn.title = "Message options";
    actionBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openActionsMenu(actionBtn, wrapper, message);
    });
    wrapper.appendChild(actionBtn);

    row.appendChild(wrapper);
    messagesEl.appendChild(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function markConversationRead() {
    if (!active) return;

    updateConversationUnreadBadge(active.kind, active.id, 0);

    socket.emit("mark_read", {
      sender_id: active.id,
      kind: active.kind,
      id: active.id
    });

    fetch(`/api/conversations/${active.kind}/${active.id}/read`, {
      method: "POST"
    }).catch(() => {});
  }

  socket.on("new_message", message => {
    const isMine = Number(message.sender_id) === currentUserId;
    const msgKind = message.group_id ? "group" : "user";
    const msgConvId = message.group_id
      ? Number(message.group_id)
      : (isMine ? Number(message.recipient_id) : Number(message.sender_id));

    const isOpen = Boolean(active && active.kind === msgKind && active.id === msgConvId);

    if (isOpen) {
      addMessage(message);
      if (!isMine) {
        markConversationRead();
      }
    } else if (!isMine) {
      // Unfocused or different conversation
      const btn = findConversationButton(msgKind, msgConvId);
      const isMuted = (btn && btn.dataset.muted === "true") || (window.notifPreferences && window.notifPreferences.mute_all);

      if (!isMuted) {
        if (window.notifPreferences && window.notifPreferences.sound_enabled) {
          playNotificationSound();
        }
        if (window.notifPreferences && window.notifPreferences.browser_notifications_enabled) {
          const senderName = message.sender_display_name || message.sender;
          const notifTitle = msgKind === "group" ? `${message.group_name || 'Group'} (${senderName})` : senderName;
          const previewText = message.body || (message.attachments && message.attachments.length ? "Sent an attachment" : "New message");
          showBrowserNotification(notifTitle, previewText, msgKind, msgConvId);
        }
      }

      // Auto-unarchive if archived
      unarchiveConversationInUI(msgKind, msgConvId);

      // Increment badge
      incrementConversationUnreadBadge(msgKind, msgConvId);
    }
  });

  socket.on("message_edited", message => {
    const row = messagesEl.querySelector(`[data-message-id="${message.id}"]`);
    if (row) {
      updateMessageRow(row, message);
    }

    document.querySelectorAll(`.quoted-reply-preview[data-reply-id="${message.id}"] .quoted-body`).forEach(el => {
      if (!message.is_deleted) {
        el.textContent = message.body;
      }
    });

    if (currentEditingMessage && currentEditingMessage.id === message.id) {
      cancelEdit();
    }
  });

  socket.on("message_deleted", data => {
    const row = messagesEl.querySelector(`[data-message-id="${data.id}"]`);
    if (row) {
      updateMessageRow(row, { id: data.id, is_deleted: true, body: "This message was deleted", reactions: [] });
    }

    document.querySelectorAll(`.quoted-reply-preview[data-reply-id="${data.id}"] .quoted-body`).forEach(el => {
      el.textContent = "This message was deleted";
      el.classList.add("deleted");
    });

    if (currentReplyTo && currentReplyTo.id === data.id) {
      currentReplyTo.body = "This message was deleted";
      if (replyTargetText) replyTargetText.textContent = "This message was deleted";
    }

    if (currentEditingMessage && currentEditingMessage.id === data.id) {
      cancelEdit();
      showToast("The message you were editing was deleted.");
    }
  });

  socket.on("reaction_added", data => {
    const row = messagesEl.querySelector(`[data-message-id="${data.message_id}"]`);
    if (row) {
      const reactionsCont = row.querySelector(".message-reactions");
      if (reactionsCont) {
        renderReactions(reactionsCont, data.message_id, data.reactions);
      }
    }
  });

  socket.on("reaction_removed", data => {
    const row = messagesEl.querySelector(`[data-message-id="${data.message_id}"]`);
    if (row) {
      const reactionsCont = row.querySelector(".message-reactions");
      if (reactionsCont) {
        renderReactions(reactionsCont, data.message_id, data.reactions);
      }
    }
  });

  socket.on("message_replied", message => {
    // Handled by new_message
  });

  socket.on("messages_read", data => {
    data.message_ids.forEach(id => {
      const row = messagesEl.querySelector(
        `[data-message-id="${id}"]`
      );

      if (row) {
        const status = row.querySelector(".message-status");

        if (status) {
          status.textContent = "✓✓";
          status.classList.add("read");
        }
      }
    });
  });

  
async function openConversation(button) {
    cancelReply();
    cancelEdit();
    clearSelectedFiles();
    active = {
        kind: button.dataset.kind,
        id: Number(button.dataset.id),
        name: button.dataset.name,
        displayName: button.dataset.displayName || button.dataset.name
    };

    document.querySelectorAll(".conversation").forEach(el =>
        el.classList.toggle("active", el === button)
    );

    title.textContent = active.kind === "user" ? active.displayName : active.name;

    if (active.kind === "group") {
        subtitle.textContent = "Group conversation";
        headerAvatar.textContent = "#";
    } else {
        const btnAvatarImg = button.querySelector(".avatar-img");
        if (btnAvatarImg) {
            headerAvatar.innerHTML = `<img src="${btnAvatarImg.src}" alt="${active.name}" class="avatar-img">`;
        } else {
            headerAvatar.textContent = (active.displayName || active.name).charAt(0).toUpperCase();
        }

        const presenceEl = document.getElementById(`presence-${active.id}`);
        const isOnline = presenceEl && presenceEl.classList.contains("is-online");
        if (isOnline) {
            subtitle.textContent = "Active now";
        } else {
            subtitle.textContent = "Loading...";
            fetch(`/api/users/${active.id}/profile`)
                .then(res => res.json())
                .then(profile => {
                    if (active && active.kind === "user" && active.id === profile.id) {
                        if (profile.online) {
                            subtitle.textContent = "Active now";
                        } else {
                            subtitle.textContent = formatLastSeen(profile.last_seen);
                        }
                    }
                })
                .catch(() => {
                    subtitle.textContent = "Offline";
                });
        }
    }

    // Show Members button only for groups
    groupInfoButton.hidden = active.kind !== "group";

    input.disabled = false;
    if (attachButton) attachButton.disabled = false;
    syncComposerPanels();
    updateSendButtonState();
    input.focus();

    messagesEl.innerHTML =
        '<div class="loading">Loading messages…</div>';

    try {
        const response = await fetch(
            `/api/history?kind=${active.kind}&id=${active.id}`
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Could not load history.");
        }

        messagesEl.innerHTML = "";

        if (!data.length) {
            messagesEl.innerHTML =
                '<div class="welcome"><div class="welcome-icon">✦</div><h2>Say hello!</h2><p>Your messages will appear here.</p></div>';
        } else {
            data.forEach(addMessage);
        }

        messagesEl.scrollTop = messagesEl.scrollHeight;

        markConversationRead();

    } catch (error) {
        messagesEl.innerHTML = "";
        showToast(error.message);
    }
}


  document.querySelectorAll(".conversation").forEach(button => {
    button.addEventListener("click", (e) => {
      if (e.target.closest(".conv-menu-trigger")) return;
      openConversation(button);
    });
  });


  // Detect when the current user starts typing
  input.addEventListener("input", () => {
    if (!active) return;

    updateSendButtonState();

    socket.emit("typing", {
      kind: active.kind,
      id: active.id
    });

    clearTimeout(typingTimer);

    typingTimer = setTimeout(() => {
      socket.emit("stop_typing", {
        kind: active.kind,
        id: active.id
      });
    }, 1200);
  });

  // Send message
  form.addEventListener("submit", async event => {
    event.preventDefault();

    const body = input.value.trim();

    if (!active) return;
    if (!body && !selectedFiles.length) return;

    clearTimeout(typingTimer);

    socket.emit("stop_typing", {
      kind: active.kind,
      id: active.id
    });

    if (currentEditingMessage) {
      const editId = currentEditingMessage.id;
      sendButton.disabled = true;
      try {
        const res = await fetch(`/api/messages/${editId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Could not edit message.");
        }
        cancelEdit();
        showToast("Message updated.");
      } catch (err) {
        showToast(err.message);
      } finally {
        updateSendButtonState();
      }
      return;
    }

    if (selectedFiles.length > 0) {
      const formData = new FormData();
      formData.append("kind", active.kind);
      formData.append("id", active.id);
      if (body) formData.append("body", body);
      if (currentReplyTo) formData.append("reply_to_id", currentReplyTo.id);
      selectedFiles.forEach(f => formData.append("files", f));

      sendButton.disabled = true;
      const originalText = sendButton.innerHTML;
      sendButton.textContent = "Uploading...";

      try {
        const res = await fetch("/api/upload", {
          method: "POST",
          body: formData
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Upload failed.");
        }
        clearSelectedFiles();
        cancelReply();
        input.value = "";
        syncComposerPanels();
        input.focus();
      } catch (err) {
        showToast(err.message);
      } finally {
        sendButton.innerHTML = originalText;
        updateSendButtonState();
      }
      return;
    }

    const reply_to_id = currentReplyTo ? currentReplyTo.id : null;

    if (active.kind === "user") {
      socket.emit("send_private", {
        recipient_id: active.id,
        body,
        reply_to_id
      });
    } else {
      socket.emit("send_group", {
        group_id: active.id,
        body,
        reply_to_id
      });
    }

    cancelReply();
    input.value = "";
    syncComposerPanels();
    updateSendButtonState();
    input.focus();
  });

  socket.on("chat_error", data => showToast(data.message || "Message could not be sent."));

  socket.on("typing_status", data => {
    if (!active) return;

    if (Number(data.sender_id) === currentUserId) return;

    if (data.kind !== active.kind) return;

    if (Number(data.id) !== active.id) return;

    clearTimeout(typingTimer);

    if (data.typing) {
      showTypingStatus(data.sender, true);

      typingTimer = setTimeout(() => {
        showTypingStatus("", false);
      }, 3000);
    } else {
      showTypingStatus("", false);
    }
  });

  socket.on("connect_error", () => showToast("Connection failed. Refresh and sign in again."));
  socket.on("presence_update", data => {
    const el = document.getElementById(`presence-${data.user_id}`);
    if (el) {
      el.textContent = data.online ? "●" : "○";
      el.classList.toggle("is-online", Boolean(data.online));
      el.title = data.online ? "Online" : "Offline";
    }
  });

  const dialog = document.getElementById("group-dialog");
  document.getElementById("new-group").addEventListener("click", () => dialog.showModal());
  document.getElementById("close-dialog").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });

  document.getElementById("group-form").addEventListener("submit", async event => {
    event.preventDefault();
    const submitBtn = event.target.querySelector('button[type="submit"]');
    if (submitBtn && submitBtn.disabled) return;
    if (submitBtn) submitBtn.disabled = true;

    const name = document.getElementById("group-name").value.trim();
    const member_ids = [...dialog.querySelectorAll('input[type="checkbox"]:checked')].map(el => Number(el.value));
    try {
      const response = await fetch("/api/groups", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, member_ids })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not create group.");
      const nav = document.getElementById("group-list");
      const empty = nav.querySelector(".empty-list");
      if (empty) empty.remove();
      const button = document.createElement("button");
      button.className = "conversation";
      button.dataset.kind = "group"; button.dataset.id = data.id; button.dataset.name = data.name;
      const avatar = document.createElement("span"); avatar.className = "avatar group-avatar"; avatar.textContent = "#";
      const label = document.createElement("span"); label.className = "conversation-name"; label.textContent = data.name;
      button.append(avatar, label);
      button.addEventListener("click", () => openConversation(button));
      nav.appendChild(button);
      dialog.close();
      event.target.reset();
      openConversation(button);
      showToast("Group created successfully!");
    } catch (error) {
      showToast(error.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const membersDialog = document.getElementById("members-dialog");
  const currentMembers = document.getElementById("current-members");
  const availableMembers = document.getElementById("available-members");
  const addMembersButton = document.getElementById("add-members-button");

  // Group Info elements
  const groupNameDisplay = document.getElementById("group-name-display");
  const editGroupNameBtn = document.getElementById("edit-group-name-btn");
  const groupRenameForm = document.getElementById("group-rename-form");
  const renameGroupInput = document.getElementById("rename-group-input");
  const saveGroupNameBtn = document.getElementById("save-group-name-btn");
  const cancelGroupNameBtn = document.getElementById("cancel-group-name-btn");
  const groupMemberCount = document.getElementById("group-member-count");
  const groupAdminsDisplay = document.getElementById("group-admins-display");
  const userRoleBadge = document.getElementById("user-role-badge");
  const addMemberSection = document.getElementById("add-member-section");
  const leaveGroupButton = document.getElementById("leave-group-button");

  // Open Group Members popup
  groupInfoButton.addEventListener("click", async () => {
    if (!active || active.kind !== "group") return;

    membersDialog.showModal();
    await loadGroupMembers();
  });

  // Close popup
  document.getElementById("close-members-dialog").addEventListener("click", () => {
    membersDialog.close();
  });

  membersDialog.addEventListener("click", event => {
    if (event.target === membersDialog) membersDialog.close();
  });

  // Toggle Rename Form
  if (editGroupNameBtn) {
    editGroupNameBtn.addEventListener("click", () => {
      groupRenameForm.hidden = false;
      renameGroupInput.value = active.name;
      renameGroupInput.focus();
    });
  }

  if (cancelGroupNameBtn) {
    cancelGroupNameBtn.addEventListener("click", () => {
      groupRenameForm.hidden = true;
    });
  }

  if (groupRenameForm) {
    groupRenameForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (!active || active.kind !== "group") return;

      const newName = renameGroupInput.value.trim();
      if (!newName) {
        showToast("Enter a group name.");
        return;
      }

      saveGroupNameBtn.disabled = true;
      try {
        const response = await fetch(`/api/groups/${active.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newName })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not update group name.");

        active.name = newName;
        title.textContent = newName;
        const convBtn = document.querySelector(`.conversation[data-kind="group"][data-id="${active.id}"] .conversation-name`);
        if (convBtn) convBtn.textContent = newName;

        groupRenameForm.hidden = true;
        showToast("Group name updated successfully!");
        await loadGroupMembers();
      } catch (err) {
        showToast(err.message);
      } finally {
        saveGroupNameBtn.disabled = false;
      }
    });
  }

  // Leave Group
  if (leaveGroupButton) {
    leaveGroupButton.addEventListener("click", async () => {
      if (!active || active.kind !== "group") return;

      if (!confirm(`Are you sure you want to leave the group "${active.name}"?`)) {
        return;
      }

      leaveGroupButton.disabled = true;
      try {
        const response = await fetch(`/api/groups/${active.id}/leave`, {
          method: "POST"
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not leave group.");

        membersDialog.close();
        showToast("You have left the group.");

        const convBtn = document.querySelector(`.conversation[data-kind="group"][data-id="${active.id}"]`);
        if (convBtn) convBtn.remove();

        resetToWelcome();
      } catch (err) {
        showToast(err.message);
      } finally {
        leaveGroupButton.disabled = false;
      }
    });
  }

  function resetToWelcome() {
    cancelReply();
    cancelEdit();
    clearSelectedFiles();
    active = null;
    syncComposerPanels();
    title.textContent = "Choose a conversation";
    subtitle.textContent = "Select a person or group to start chatting";
    headerAvatar.textContent = "✦";
    groupInfoButton.hidden = true;
    input.disabled = true;
    sendButton.disabled = true;
    if (attachButton) attachButton.disabled = true;
    messagesEl.innerHTML =
      '<div class="welcome"><div class="welcome-icon">✉</div><h2>Your conversations belong here</h2><p>Choose a contact on the left, or create a group to get started.</p></div>';
    document.querySelectorAll(".conversation").forEach(el => el.classList.remove("active"));
  }

  // Load group members
  async function loadGroupMembers() {
    if (!active || active.kind !== "group") return;

    currentMembers.innerHTML = '<p class="empty-list">Loading members...</p>';
    availableMembers.innerHTML = '<p class="empty-list">Loading users...</p>';

    try {
      const [membersRes, groupRes, usersRes] = await Promise.all([
        fetch(`/api/groups/${active.id}/members`),
        fetch(`/api/groups/${active.id}`),
        fetch("/api/users")
      ]);

      const members = await membersRes.json();
      if (!membersRes.ok || !Array.isArray(members)) {
        throw new Error(members.error || "Could not load group members.");
      }

      const groupInfo = await groupRes.json();
      if (!groupRes.ok) {
        throw new Error(groupInfo.error || "Could not load group information.");
      }

      const currentUserIsAdmin = Boolean(groupInfo.is_admin);

      // Populate group information
      if (groupNameDisplay) groupNameDisplay.textContent = groupInfo.name;
      if (groupMemberCount) groupMemberCount.textContent = groupInfo.member_count;
      if (groupAdminsDisplay) {
        groupAdminsDisplay.textContent = groupInfo.admins && groupInfo.admins.length ? groupInfo.admins.join(", ") : "None";
      }
      if (userRoleBadge) {
        userRoleBadge.textContent = currentUserIsAdmin ? "Admin" : "Member";
        userRoleBadge.className = "badge " + (currentUserIsAdmin ? "admin-badge" : "member-badge");
      }

      // Show/hide admin-only controls
      if (editGroupNameBtn) editGroupNameBtn.hidden = !currentUserIsAdmin;
      if (groupRenameForm) groupRenameForm.hidden = true;
      if (addMemberSection) addMemberSection.hidden = !currentUserIsAdmin;

      // Render Current Members
      currentMembers.innerHTML = "";
      if (!members.length) {
        currentMembers.innerHTML = '<p class="empty-list">No members found.</p>';
      } else {
        members.forEach(member => {
          const div = document.createElement("div");
          div.className = "member-item";

          const left = document.createElement("div");
          left.className = "member-left";

          const nameSpan = document.createElement("span");
          nameSpan.className = "member-name";
          nameSpan.textContent = (member.display_name || member.username) + (member.id === currentUserId ? " (You)" : "");
          nameSpan.style.cursor = "pointer";
          nameSpan.title = "View profile";
          nameSpan.addEventListener("click", () => openUserProfilePopup(member.id));

          const statusSpan = document.createElement("span");
          statusSpan.className = "presence" + (member.online ? " is-online" : "");
          statusSpan.textContent = member.online ? "● Online" : "○ Offline";

          left.append(nameSpan);

          if (member.is_admin) {
            const adminBadge = document.createElement("span");
            adminBadge.className = "badge admin-badge";
            adminBadge.textContent = "Admin";
            left.append(adminBadge);
          }

          left.append(statusSpan);
          div.appendChild(left);

          // Admin controls for other members
          if (currentUserIsAdmin && member.id !== currentUserId) {
            const actions = document.createElement("div");
            actions.className = "member-actions";

            // Promote / Demote button
            const roleBtn = document.createElement("button");
            roleBtn.type = "button";
            roleBtn.className = "action-btn " + (member.is_admin ? "demote-btn" : "promote-btn");
            roleBtn.textContent = member.is_admin ? "Demote" : "Make Admin";
            roleBtn.title = member.is_admin ? "Demote from Admin" : "Promote to Admin";

            roleBtn.addEventListener("click", async () => {
              const confirmMsg = member.is_admin
                ? `Are you sure you want to demote ${member.username} from admin?`
                : `Are you sure you want to promote ${member.username} to admin?`;
              if (!confirm(confirmMsg)) return;

              roleBtn.disabled = true;
              try {
                const res = await fetch(`/api/groups/${active.id}/members/${member.id}/role`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ is_admin: !member.is_admin })
                });
                const resData = await res.json();
                if (!res.ok) throw new Error(resData.error || "Could not update role.");

                showToast(resData.message || "Role updated successfully!");
                await loadGroupMembers();
              } catch (err) {
                showToast(err.message);
              } finally {
                roleBtn.disabled = false;
              }
            });

            // Remove Member button
            const removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "action-btn remove-btn";
            removeBtn.textContent = "Remove";
            removeBtn.title = "Remove from Group";

            removeBtn.addEventListener("click", async () => {
              if (!confirm(`Are you sure you want to remove ${member.username} from this group?`)) return;

              removeBtn.disabled = true;
              try {
                const res = await fetch(`/api/groups/${active.id}/members/${member.id}`, {
                  method: "DELETE"
                });
                const resData = await res.json();
                if (!res.ok) throw new Error(resData.error || "Could not remove member.");

                showToast(resData.message || "Member removed successfully!");
                await loadGroupMembers();
              } catch (err) {
                showToast(err.message);
              } finally {
                removeBtn.disabled = false;
              }
            });

            actions.append(roleBtn, removeBtn);
            div.appendChild(actions);
          }

          currentMembers.appendChild(div);
        });
      }

      // Render Available Users (only if admin)
      if (currentUserIsAdmin) {
        const users = await usersRes.json();
        if (!usersRes.ok || !Array.isArray(users)) {
          throw new Error(users.error || "Could not load available users.");
        }

        availableMembers.innerHTML = "";
        const available = users.filter(user =>
          !members.some(member => member.id === user.id)
        );

        if (!available.length) {
          availableMembers.innerHTML = '<p class="empty-list">All users are already members of this group.</p>';
        } else {
          available.forEach(user => {
            const label = document.createElement("label");
            label.className = "member-option";

            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.value = user.id;

            label.appendChild(checkbox);
            label.append(` ${user.username}`);
            availableMembers.appendChild(label);
          });
        }
      }

    } catch (error) {
      showToast(error.message);
    }
  }

  // Add selected members
  addMembersButton.addEventListener("click", async () => {
    if (!active || active.kind !== "group") return;
    if (addMembersButton.disabled) return;

    const selected = [
      ...availableMembers.querySelectorAll('input[type="checkbox"]:checked')
    ].map(checkbox => Number(checkbox.value));

    if (!selected.length) {
      showToast("Select at least one member.");
      return;
    }

    addMembersButton.disabled = true;
    const originalText = addMembersButton.textContent;
    addMembersButton.textContent = "Adding...";

    try {
      const response = await fetch(
        `/api/groups/${active.id}/members`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            member_ids: selected
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Could not add members.");
      }

      showToast(data.message || "Members added successfully!");
      await loadGroupMembers();

    } catch (error) {
      showToast(error.message);
    } finally {
      addMembersButton.disabled = false;
      addMembersButton.textContent = originalText;
    }
  });

  // Real-time group notifications
  socket.on("group_member_added", data => {
    if (data.added_user_ids && data.added_user_ids.includes(currentUserId)) {
      let btn = document.querySelector(`.conversation[data-kind="group"][data-id="${data.group_id}"]`);
      if (!btn) {
        const nav = document.getElementById("group-list");
        const empty = nav.querySelector(".empty-list");
        if (empty) empty.remove();
        btn = document.createElement("button");
        btn.className = "conversation";
        btn.dataset.kind = "group";
        btn.dataset.id = data.group_id;
        btn.dataset.name = data.group_name;
        btn.innerHTML = `<span class="avatar group-avatar">#</span><span class="conversation-name">${data.group_name}</span>`;
        btn.addEventListener("click", () => openConversation(btn));
        nav.appendChild(btn);
      }
      showToast(`You were added to group "${data.group_name}"`);
    }

    if (active && active.kind === "group" && active.id === data.group_id) {
      if (membersDialog && membersDialog.open) {
        loadGroupMembers();
      }
    }
  });

  socket.on("group_member_removed", data => {
    if (data.user_id === currentUserId) {
      showToast(`You have been removed from group "${data.group_name || 'Group'}"`);
      const btn = document.querySelector(`.conversation[data-kind="group"][data-id="${data.group_id}"]`);
      if (btn) btn.remove();

      if (active && active.kind === "group" && active.id === data.group_id) {
        if (membersDialog && membersDialog.open) membersDialog.close();
        resetToWelcome();
      }
    } else {
      if (active && active.kind === "group" && active.id === data.group_id) {
        if (membersDialog && membersDialog.open) {
          loadGroupMembers();
        }
      }
    }
  });

  socket.on("group_role_updated", data => {
    if (data.user_id === currentUserId) {
      showToast(`Your role in "${data.group_name}" was changed to ${data.is_admin ? "Admin" : "Member"}`);
    }

    if (active && active.kind === "group" && active.id === data.group_id) {
      if (membersDialog && membersDialog.open) {
        loadGroupMembers();
      }
    }
  });

  socket.on("group_renamed", data => {
    const btn = document.querySelector(`.conversation[data-kind="group"][data-id="${data.group_id}"] .conversation-name`);
    if (btn) btn.textContent = data.name;

    if (active && active.kind === "group" && active.id === data.group_id) {
      active.name = data.name;
      title.textContent = data.name;
      if (membersDialog && membersDialog.open) {
        loadGroupMembers();
      }
    }
  });

  socket.on("group_member_left", data => {
    if (active && active.kind === "group" && active.id === data.group_id) {
      if (membersDialog && membersDialog.open) {
        loadGroupMembers();
      }
    }
  });

  // =========================================================
  // PHASE 5: USER PROFILES & PRESENCE JAVASCRIPT
  // =========================================================

  function formatLastSeen(isoString) {
    if (!isoString) return "Last seen recently";
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return "Last seen recently";
      const now = new Date();
      const diffSec = Math.floor((now - date) / 1000);
      if (diffSec < 60) return "Last seen just now";
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return `Last seen ${diffMin}m ago`;
      const diffHours = Math.floor(diffMin / 60);
      if (diffHours < 24) return `Last seen ${diffHours}h ago`;
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays < 7) return `Last seen ${diffDays}d ago`;
      return `Last seen ${date.toLocaleDateString()}`;
    } catch (e) {
      return "Last seen recently";
    }
  }

  async function openUserProfilePopup(userId) {
    const popup = document.getElementById("profile-popup-dialog");
    if (!popup) return;

    popup.dataset.userId = userId;
    popup.showModal();

    const avatarEl = document.getElementById("popup-avatar");
    const presenceDot = document.getElementById("popup-presence-dot");
    const displayNameEl = document.getElementById("popup-display-name");
    const usernameEl = document.getElementById("popup-username");
    const presenceText = document.getElementById("popup-presence-text");
    const statusEl = document.getElementById("popup-status");
    const aboutEl = document.getElementById("popup-about");
    const lastSeenEl = document.getElementById("popup-last-seen");
    const editBtn = document.getElementById("popup-edit-btn");
    const msgBtn = document.getElementById("popup-message-btn");

    if (displayNameEl) displayNameEl.textContent = "Loading...";
    if (usernameEl) usernameEl.textContent = "...";
    if (presenceText) presenceText.textContent = "...";
    if (statusEl) statusEl.textContent = "...";
    if (aboutEl) aboutEl.textContent = "...";
    if (lastSeenEl) lastSeenEl.textContent = "...";

    if (userId === currentUserId) {
      if (editBtn) editBtn.hidden = false;
      if (msgBtn) msgBtn.hidden = true;
    } else {
      if (editBtn) editBtn.hidden = true;
      if (msgBtn) msgBtn.hidden = false;
    }

    try {
      const res = await fetch(`/api/users/${userId}/profile`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load profile.");

      if (displayNameEl) displayNameEl.textContent = data.display_name || data.username;
      if (usernameEl) usernameEl.textContent = `@${data.username}`;

      if (avatarEl) {
        if (data.avatar_url) {
          avatarEl.innerHTML = `<img src="${data.avatar_url}?t=${Date.now()}" alt="${data.username}" class="avatar-img">`;
        } else {
          avatarEl.textContent = (data.display_name || data.username)[0].toUpperCase();
        }
      }

      if (data.online) {
        if (presenceDot) presenceDot.classList.add("is-online");
        if (presenceText) presenceText.textContent = "● Online now";
        if (lastSeenEl) lastSeenEl.textContent = "Currently active";
      } else {
        if (presenceDot) presenceDot.classList.remove("is-online");
        if (presenceText) presenceText.textContent = "Offline";
        if (lastSeenEl) lastSeenEl.textContent = formatLastSeen(data.last_seen);
      }

      if (statusEl) statusEl.textContent = data.status_message || "No status set";
      if (aboutEl) aboutEl.textContent = data.about || "No bio provided yet.";
    } catch (err) {
      showToast(err.message || "Failed to load user profile.");
    }
  }

  async function openProfileSettingsDialog() {
    const settingsDialog = document.getElementById("profile-settings-dialog");
    if (!settingsDialog) return;

    settingsDialog.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === "tab-profile"));
    settingsDialog.querySelectorAll(".settings-tab-panel").forEach(p => p.classList.toggle("active", p.id === "tab-profile"));

    settingsDialog.showModal();

    try {
      const res = await fetch("/api/profile/me");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load profile.");

      const dispInput = document.getElementById("profile-display-name");
      const statusInput = document.getElementById("profile-status-message");
      const aboutInput = document.getElementById("profile-about");
      const previewAvatar = document.getElementById("settings-avatar-preview");

      if (dispInput) dispInput.value = data.raw_display_name || "";
      if (statusInput) statusInput.value = data.status_message || "";
      if (aboutInput) aboutInput.value = data.about || "";

      if (previewAvatar) {
        if (data.avatar_url) {
          previewAvatar.innerHTML = `<img src="${data.avatar_url}?t=${Date.now()}" alt="${data.username}" class="avatar-img">`;
        } else {
          previewAvatar.textContent = (data.display_name || data.username)[0].toUpperCase();
        }
      }

      fetch("/api/notifications/preferences")
        .then(r => r.json())
        .then(pref => {
          if (pref) {
            window.notifPreferences = pref;
            const cbBrowser = document.getElementById("pref-browser-notifications");
            const cbSound = document.getElementById("pref-sound-notifications");
            const cbMute = document.getElementById("pref-mute-all");
            const cbPreview = document.getElementById("pref-show-preview");
            if (cbBrowser) cbBrowser.checked = Boolean(pref.browser_notifications_enabled);
            if (cbSound) cbSound.checked = Boolean(pref.sound_enabled);
            if (cbMute) cbMute.checked = Boolean(pref.mute_all);
            if (cbPreview) cbPreview.checked = Boolean(pref.show_message_preview);
            updateQuickSoundBtn();
          }
        })
        .catch(() => {});
    } catch (err) {
      showToast(err.message || "Failed to load profile data.");
    }
  }

  // Settings Tabs
  document.querySelectorAll(".settings-tabs .tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tabId = btn.dataset.tab;
      document.querySelectorAll(".settings-tabs .tab-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".settings-tab-panel").forEach(panel => panel.classList.toggle("active", panel.id === tabId));
    });
  });

  // Status Presets
  document.querySelectorAll(".status-preset-chips .status-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const statusInput = document.getElementById("profile-status-message");
      if (statusInput) statusInput.value = chip.dataset.status;
    });
  });

  // Edit Profile Form
  const editProfileForm = document.getElementById("edit-profile-form");
  if (editProfileForm) {
    editProfileForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById("save-profile-btn");
      if (saveBtn) saveBtn.disabled = true;

      const displayName = document.getElementById("profile-display-name").value.trim();
      const statusMessage = document.getElementById("profile-status-message").value.trim();
      const about = document.getElementById("profile-about").value.trim();

      try {
        const res = await fetch("/api/profile/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            display_name: displayName,
            status_message: statusMessage,
            about: about
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to update profile.");

        showToast("Profile updated successfully.");
        const settingsDialog = document.getElementById("profile-settings-dialog");
        if (settingsDialog) settingsDialog.close();

        const myName = document.getElementById("current-user-name");
        if (myName) myName.textContent = data.display_name || currentUsername;
        const myStatus = document.getElementById("current-user-status");
        if (myStatus) myStatus.textContent = data.status_message || "Available";
      } catch (err) {
        showToast(err.message || "Failed to save profile.");
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }

  // Cancel Profile Settings
  const cancelProfileBtn = document.getElementById("cancel-profile-btn");
  if (cancelProfileBtn) {
    cancelProfileBtn.addEventListener("click", () => {
      const settingsDialog = document.getElementById("profile-settings-dialog");
      if (settingsDialog) settingsDialog.close();
    });
  }

  // Avatar Upload
  const avatarFileInput = document.getElementById("avatar-file-input");
  if (avatarFileInput) {
    avatarFileInput.addEventListener("change", async () => {
      const file = avatarFileInput.files[0];
      if (!file) return;

      if (file.size > 5 * 1024 * 1024) {
        showToast("Image exceeds maximum size of 5 MB.");
        avatarFileInput.value = "";
        return;
      }

      const formData = new FormData();
      formData.append("avatar", file);

      try {
        const res = await fetch("/api/profile/me/avatar", {
          method: "POST",
          body: formData
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to upload avatar.");

        showToast("Profile picture updated.");
        const previewAvatar = document.getElementById("settings-avatar-preview");
        if (previewAvatar) {
          previewAvatar.innerHTML = `<img src="${data.avatar_url}?t=${Date.now()}" alt="My Avatar" class="avatar-img">`;
        }
        const myAvatar = document.getElementById("current-user-avatar");
        if (myAvatar) {
          myAvatar.innerHTML = `<img src="${data.avatar_url}?t=${Date.now()}" alt="My Avatar" class="avatar-img">`;
        }
      } catch (err) {
        showToast(err.message || "Failed to upload avatar.");
      } finally {
        avatarFileInput.value = "";
      }
    });
  }

  // Remove Avatar
  const removeAvatarBtn = document.getElementById("remove-avatar-btn");
  if (removeAvatarBtn) {
    removeAvatarBtn.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/profile/me/avatar", {
          method: "DELETE"
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to remove avatar.");

        showToast("Profile picture removed.");
        const previewAvatar = document.getElementById("settings-avatar-preview");
        if (previewAvatar) {
          previewAvatar.textContent = currentUsername[0].toUpperCase();
        }
        const myAvatar = document.getElementById("current-user-avatar");
        if (myAvatar) {
          myAvatar.textContent = currentUsername[0].toUpperCase();
        }
      } catch (err) {
        showToast(err.message || "Failed to remove avatar.");
      }
    });
  }

  // Change Password Form
  const changePasswordForm = document.getElementById("change-password-form");
  if (changePasswordForm) {
    changePasswordForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const currentPassword = document.getElementById("current-password").value;
      const newPassword = document.getElementById("new-password").value;
      const confirmPassword = document.getElementById("confirm-password").value;

      if (newPassword.length < 8) {
        showToast("New password must be at least 8 characters long.");
        return;
      }
      if (newPassword !== confirmPassword) {
        showToast("New passwords do not match.");
        return;
      }

      const savePassBtn = document.getElementById("save-password-btn");
      if (savePassBtn) savePassBtn.disabled = true;

      try {
        const res = await fetch("/api/profile/me/password", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
            confirm_password: confirmPassword
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to change password.");

        showToast("Password changed successfully.");
        changePasswordForm.reset();
        const settingsDialog = document.getElementById("profile-settings-dialog");
        if (settingsDialog) settingsDialog.close();
      } catch (err) {
        showToast(err.message || "Failed to change password.");
      } finally {
        if (savePassBtn) savePassBtn.disabled = false;
      }
    });
  }

  // Dialog Close Controls
  const closeSettingsBtn = document.getElementById("close-profile-settings");
  const settingsDialog = document.getElementById("profile-settings-dialog");
  if (closeSettingsBtn && settingsDialog) {
    closeSettingsBtn.addEventListener("click", () => settingsDialog.close());
    settingsDialog.addEventListener("click", e => {
      if (e.target === settingsDialog) settingsDialog.close();
    });
  }

  const closeProfilePopupBtn = document.getElementById("close-profile-popup");
  const profilePopupDialog = document.getElementById("profile-popup-dialog");
  if (closeProfilePopupBtn && profilePopupDialog) {
    closeProfilePopupBtn.addEventListener("click", () => profilePopupDialog.close());
    profilePopupDialog.addEventListener("click", e => {
      if (e.target === profilePopupDialog) profilePopupDialog.close();
    });
  }

  const popupEditBtn = document.getElementById("popup-edit-btn");
  if (popupEditBtn) {
    popupEditBtn.addEventListener("click", () => {
      if (profilePopupDialog) profilePopupDialog.close();
      openProfileSettingsDialog();
    });
  }

  const popupMsgBtn = document.getElementById("popup-message-btn");
  if (popupMsgBtn) {
    popupMsgBtn.addEventListener("click", () => {
      const targetUid = profilePopupDialog.dataset.userId;
      if (profilePopupDialog) profilePopupDialog.close();
      const targetBtn = document.querySelector(`.conversation[data-kind="user"][data-id="${targetUid}"]`);
      if (targetBtn) targetBtn.click();
    });
  }

  // Header & Sidebar Clicks
  const headerAvatarEl = document.getElementById("header-avatar");
  const chatHeaderInfoEl = document.getElementById("chat-header-info");
  if (headerAvatarEl) {
    headerAvatarEl.addEventListener("click", () => {
      if (active && active.kind === "user") {
        openUserProfilePopup(active.id);
      }
    });
  }
  if (chatHeaderInfoEl) {
    chatHeaderInfoEl.addEventListener("click", () => {
      if (active && active.kind === "user") {
        openUserProfilePopup(active.id);
      }
    });
  }

  const currentUserProfileBtn = document.getElementById("current-user-avatar");
  const currentUserInfoBlock = document.getElementById("current-user-info-block");
  const openProfileSettingsBtn = document.getElementById("open-profile-settings");
  if (currentUserProfileBtn) currentUserProfileBtn.addEventListener("click", openProfileSettingsDialog);
  if (currentUserInfoBlock) currentUserInfoBlock.addEventListener("click", openProfileSettingsDialog);
  if (openProfileSettingsBtn) openProfileSettingsBtn.addEventListener("click", openProfileSettingsDialog);

  // Socket Events for Phase 5 Presence & Profile
  socket.on("user_online", data => {
    const el = document.getElementById(`presence-${data.user_id}`);
    if (el) {
      el.textContent = "●";
      el.classList.add("is-online");
      el.title = "Online";
    }
    if (active && active.kind === "user" && active.id === data.user_id) {
      subtitle.textContent = "Active now";
    }
    const popup = document.getElementById("profile-popup-dialog");
    if (popup && popup.open && Number(popup.dataset.userId) === data.user_id) {
      const dot = document.getElementById("popup-presence-dot");
      const txt = document.getElementById("popup-presence-text");
      const seen = document.getElementById("popup-last-seen");
      if (dot) dot.classList.add("is-online");
      if (txt) txt.textContent = "● Online now";
      if (seen) seen.textContent = "Currently active";
    }
  });

  socket.on("user_offline", data => {
    const el = document.getElementById(`presence-${data.user_id}`);
    if (el) {
      el.textContent = "○";
      el.classList.remove("is-online");
      el.title = "Offline";
    }
    if (active && active.kind === "user" && active.id === data.user_id) {
      subtitle.textContent = formatLastSeen(data.last_seen);
    }
    const popup = document.getElementById("profile-popup-dialog");
    if (popup && popup.open && Number(popup.dataset.userId) === data.user_id) {
      const dot = document.getElementById("popup-presence-dot");
      const txt = document.getElementById("popup-presence-text");
      const seen = document.getElementById("popup-last-seen");
      if (dot) dot.classList.remove("is-online");
      if (txt) txt.textContent = "Offline";
      if (seen) seen.textContent = formatLastSeen(data.last_seen);
    }
  });

  socket.on("profile_updated", data => {
    const btn = document.querySelector(`.conversation[data-kind="user"][data-id="${data.user_id}"]`);
    if (btn) {
      const nameEl = btn.querySelector(".conversation-name");
      if (nameEl) nameEl.textContent = data.display_name;
      btn.dataset.displayName = data.display_name;
    }
    if (data.user_id === currentUserId) {
      const myName = document.getElementById("current-user-name");
      if (myName) myName.textContent = data.display_name;
      const myStatus = document.getElementById("current-user-status");
      if (myStatus && data.status_message) myStatus.textContent = data.status_message;
    }
    if (active && active.kind === "user" && active.id === data.user_id) {
      title.textContent = data.display_name;
    }
    document.querySelectorAll(`.message-row[data-sender-id="${data.user_id}"] .message-sender`).forEach(el => {
      el.textContent = data.display_name;
    });
  });

  socket.on("avatar_updated", data => {
    const avatarUrl = data.avatar_url;
    const userAvatars = document.querySelectorAll(`.user-avatar[data-user-id="${data.user_id}"]`);
    userAvatars.forEach(av => {
      if (avatarUrl) {
        av.innerHTML = `<img src="${avatarUrl}?t=${Date.now()}" alt="${data.username}" class="avatar-img">`;
      } else {
        av.textContent = (data.username || "U")[0].toUpperCase();
      }
    });

    if (data.user_id === currentUserId) {
      const myAvatar = document.getElementById("current-user-avatar");
      if (myAvatar) {
        if (avatarUrl) {
          myAvatar.innerHTML = `<img src="${avatarUrl}?t=${Date.now()}" alt="My Avatar" class="avatar-img">`;
        } else {
          myAvatar.textContent = currentUsername[0].toUpperCase();
        }
      }
      const previewAvatar = document.getElementById("settings-avatar-preview");
      if (previewAvatar) {
        if (avatarUrl) {
          previewAvatar.innerHTML = `<img src="${avatarUrl}?t=${Date.now()}" alt="My Avatar" class="avatar-img">`;
        } else {
          previewAvatar.textContent = currentUsername[0].toUpperCase();
        }
      }
    }

    if (active && active.kind === "user" && active.id === data.user_id) {
      if (avatarUrl) {
        headerAvatar.innerHTML = `<img src="${avatarUrl}?t=${Date.now()}" alt="${data.username}" class="avatar-img">`;
      } else {
        headerAvatar.textContent = (data.username || "U")[0].toUpperCase();
      }
    }
  });

  socket.on("status_updated", data => {
    if (data.user_id === currentUserId) {
      const myStatus = document.getElementById("current-user-status");
      if (myStatus) myStatus.textContent = data.status_message || "Available";
    }
    const popup = document.getElementById("profile-popup-dialog");
    if (popup && popup.open && Number(popup.dataset.userId) === data.user_id) {
      const statusBadge = document.getElementById("popup-status");
      if (statusBadge) statusBadge.textContent = data.status_message || "No status set";
    }
  });

  // =========================================================================
  // Phase 6: Notifications & Chat Experience
  // =========================================================================

  window.notifPreferences = {
    browser_notifications_enabled: false,
    sound_enabled: true,
    mute_all: false,
    show_message_preview: true
  };

  // Initial load of preferences
  fetch("/api/notifications/preferences")
    .then(r => r.json())
    .then(p => {
      if (p) {
        window.notifPreferences = p;
        updateQuickSoundBtn();
      }
    })
    .catch(() => {});

  function updateQuickSoundBtn() {
    const btn = document.getElementById("quick-sound-btn");
    if (!btn) return;
    const isMuted = window.notifPreferences.mute_all || !window.notifPreferences.sound_enabled;
    btn.textContent = isMuted ? "🔕" : "🔔";
    btn.title = isMuted ? "Sound muted (click to unmute)" : "Sound enabled (click to mute)";
  }

  const quickSoundBtn = document.getElementById("quick-sound-btn");
  if (quickSoundBtn) {
    quickSoundBtn.addEventListener("click", async () => {
      const currentlyMuted = window.notifPreferences.mute_all || !window.notifPreferences.sound_enabled;
      const newSoundEnabled = currentlyMuted;
      const newMuteAll = !currentlyMuted ? true : false;

      try {
        const res = await fetch("/api/notifications/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sound_enabled: newSoundEnabled,
            mute_all: newMuteAll
          })
        });
        const data = await res.json();
        if (res.ok) {
          window.notifPreferences = data;
          updateQuickSoundBtn();
          showToast(currentlyMuted ? "Sound unmuted." : "Sound muted.");
        }
      } catch (e) {
        showToast("Failed to update sound setting.");
      }
    });
  }

  let audioCtx = null;
  function ensureAudioContext() {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext && !audioCtx) {
        audioCtx = new AudioContext();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
    } catch (e) {}
  }
  document.addEventListener("click", ensureAudioContext, { once: false, passive: true });

  function playNotificationSound() {
    if (window.notifPreferences.mute_all || !window.notifPreferences.sound_enabled) return;

    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) {
        if (!audioCtx) audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const now = audioCtx.currentTime;
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();
        const gain = audioCtx.createGain();

        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(880, now);
        osc1.frequency.exponentialRampToValueAtTime(1320, now + 0.12);

        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(1760, now);
        osc2.frequency.exponentialRampToValueAtTime(880, now + 0.18);

        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(audioCtx.destination);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.36);
        osc2.stop(now + 0.36);
        return;
      }
    } catch (e) {}

    const audioEl = document.getElementById("notification-sound");
    if (audioEl) {
      audioEl.currentTime = 0;
      audioEl.play().catch(() => {});
    }
  }

  function requestBrowserNotificationPermission() {
    if (!("Notification" in window)) {
      showToast("Browser notifications are not supported by this browser.");
      return Promise.resolve("unsupported");
    }
    if (Notification.permission === "granted") {
      showToast("Browser notifications are already enabled.");
      return Promise.resolve("granted");
    }
    if (Notification.permission === "denied") {
      showToast("Desktop notifications are blocked by your browser settings.");
      return Promise.resolve("denied");
    }
    return Notification.requestPermission().then(permission => {
      if (permission === "granted") {
        showToast("Desktop notifications enabled!");
      } else {
        showToast("Notification permission was denied.");
      }
      return permission;
    });
  }

  function showBrowserNotification(title, body, convKind, convId) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    if (window.notifPreferences.mute_all || !window.notifPreferences.browser_notifications_enabled) return;

    try {
      const text = window.notifPreferences.show_message_preview ? (body || "New message") : "New message";
      const notif = new Notification(title, {
        body: text,
        tag: `pulsechat-${convKind}-${convId}`
      });
      notif.onclick = () => {
        window.focus();
        const btn = findConversationButton(convKind, convId);
        if (btn) openConversation(btn);
        notif.close();
      };
    } catch (e) {}
  }

  function findConversationButton(kind, id) {
    return document.querySelector(`.conversation[data-kind="${kind}"][data-id="${id}"]`);
  }

  function updateConversationUnreadBadge(kind, id, count) {
    const badge = document.getElementById(`unread-${kind}-${id}`);
    if (badge) {
      if (count > 0) {
        badge.textContent = count > 99 ? "99+" : count;
        badge.hidden = false;
      } else {
        badge.textContent = "0";
        badge.hidden = true;
      }
    }
    const btn = findConversationButton(kind, id);
    if (btn) btn.dataset.unread = count;
  }

  function incrementConversationUnreadBadge(kind, id) {
    const badge = document.getElementById(`unread-${kind}-${id}`);
    let current = 0;
    if (badge && !badge.hidden) {
      current = parseInt(badge.textContent, 10) || 0;
    }
    const next = current + 1;
    updateConversationUnreadBadge(kind, id, next);
  }

  socket.on("unread_update", data => {
    if (active && active.kind === data.conversation_type && active.id === data.conversation_id && document.hasFocus()) {
      markConversationRead();
      return;
    }
    updateConversationUnreadBadge(data.conversation_type, data.conversation_id, data.unread_count);
  });

  // Sidebar Message Search
  const searchInput = document.getElementById("conversation-search-input");
  const clearSearchBtn = document.getElementById("clear-search-btn");
  const searchResultsPanel = document.getElementById("search-results-panel");
  const searchResultsList = document.getElementById("search-results-list");
  const searchResultsCount = document.getElementById("search-results-count");
  const closeSearchResultsBtn = document.getElementById("close-search-results");

  let searchTimer = null;

  function closeSearchPanel() {
    if (searchResultsPanel) searchResultsPanel.hidden = true;
    if (searchInput) searchInput.value = "";
    if (clearSearchBtn) clearSearchBtn.hidden = true;
  }

  if (clearSearchBtn) clearSearchBtn.addEventListener("click", closeSearchPanel);
  if (closeSearchResultsBtn) closeSearchResultsBtn.addEventListener("click", closeSearchPanel);

  function escapeRegex(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightSnippet(text, query) {
    if (!text) return "";
    if (!query) return text;
    const words = query.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return text;
    const pattern = new RegExp(`(${words.map(escapeRegex).join("|")})`, "gi");
    return text.replace(pattern, "<mark>$1</mark>");
  }

  async function performSearch(query) {
    const q = query.trim();
    if (!q) {
      if (searchResultsPanel) searchResultsPanel.hidden = true;
      if (clearSearchBtn) clearSearchBtn.hidden = true;
      return;
    }

    if (clearSearchBtn) clearSearchBtn.hidden = false;
    if (searchResultsPanel) {
      searchResultsPanel.hidden = false;
      searchResultsCount.textContent = "Searching...";
      searchResultsList.innerHTML = '<div class="search-no-results">Searching messages...</div>';
    }

    try {
      const res = await fetch(`/api/messages/search?q=${encodeURIComponent(q)}`);
      const results = await res.json();
      if (!res.ok) throw new Error(results.error || "Search failed.");

      if (!results.length) {
        searchResultsCount.textContent = "0 results";
        searchResultsList.innerHTML = '<div class="search-no-results">No messages found.</div>';
        return;
      }

      searchResultsCount.textContent = `${results.length} result${results.length === 1 ? '' : 's'}`;
      searchResultsList.innerHTML = "";

      results.forEach(item => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "search-result-item";

        const header = document.createElement("div");
        header.className = "search-result-header";

        const senderSpan = document.createElement("span");
        senderSpan.className = "search-result-sender";
        senderSpan.textContent = item.sender;

        const targetSpan = document.createElement("span");
        targetSpan.className = "search-result-target";
        targetSpan.textContent = item.conversation_type === "group" ? `in #${item.group_name}` : (item.recipient ? `to ${item.recipient}` : "");

        const timeSpan = document.createElement("span");
        timeSpan.className = "search-result-time";
        timeSpan.textContent = formatTime(item.timestamp);

        header.append(senderSpan, targetSpan, timeSpan);

        const snippetDiv = document.createElement("div");
        snippetDiv.className = "search-result-snippet";
        snippetDiv.innerHTML = highlightSnippet(item.body || (item.attachments && item.attachments.length ? "[Attachment]" : ""), q);

        btn.append(header, snippetDiv);

        btn.addEventListener("click", async () => {
          closeSearchPanel();

          const targetBtn = findConversationButton(item.conversation_type, item.conversation_id);
          if (targetBtn) {
            unarchiveConversationInUI(item.conversation_type, item.conversation_id);
            await openConversation(targetBtn);

            const jumpToMsg = () => {
              const msgRow = messagesEl.querySelector(`[data-message-id="${item.id}"]`);
              if (msgRow) {
                msgRow.scrollIntoView({ behavior: "smooth", block: "center" });
                msgRow.classList.remove("highlight-search-message");
                void msgRow.offsetWidth;
                msgRow.classList.add("highlight-search-message");
                setTimeout(() => msgRow.classList.remove("highlight-search-message"), 2600);
              }
            };

            jumpToMsg();
            setTimeout(jumpToMsg, 300);
          }
        });

        searchResultsList.appendChild(btn);
      });
    } catch (err) {
      if (searchResultsList) {
        searchResultsList.innerHTML = `<div class="search-no-results">${err.message || 'Error searching.'}</div>`;
      }
    }
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => performSearch(searchInput.value), 250);
    });
  }

  // Pin, Mute, Archive Context Menu
  const contextMenu = document.getElementById("conv-context-menu");
  const ctxPinBtn = document.getElementById("ctx-pin-btn");
  const ctxPinLabel = document.getElementById("ctx-pin-label");
  const ctxMuteBtn = document.getElementById("ctx-mute-btn");
  const ctxMuteLabel = document.getElementById("ctx-mute-label");
  const ctxArchiveBtn = document.getElementById("ctx-archive-btn");
  const ctxArchiveLabel = document.getElementById("ctx-archive-label");
  const ctxMarkReadBtn = document.getElementById("ctx-mark-read-btn");

  let contextTarget = null; // { kind, id, button }

  function closeContextMenu() {
    if (contextMenu) contextMenu.hidden = true;
    contextTarget = null;
  }

  document.addEventListener("click", (e) => {
    if (contextMenu && !e.target.closest("#conv-context-menu") && !e.target.closest(".conv-menu-trigger")) {
      closeContextMenu();
    }
  });

  function openContextMenu(e, btn) {
    e.preventDefault();
    e.stopPropagation();

    const kind = btn.dataset.kind;
    const id = Number(btn.dataset.id);
    const isPinned = btn.dataset.pinned === "true";
    const isMuted = btn.dataset.muted === "true";
    const isArchived = btn.dataset.archived === "true";

    contextTarget = { kind, id, button: btn };

    if (ctxPinLabel) ctxPinLabel.textContent = isPinned ? "Unpin conversation" : "Pin conversation";
    if (ctxMuteLabel) ctxMuteLabel.textContent = isMuted ? "Unmute notifications" : "Mute notifications";
    if (ctxArchiveLabel) ctxArchiveLabel.textContent = isArchived ? "Unarchive conversation" : "Archive conversation";

    if (contextMenu) {
      contextMenu.hidden = false;
      const x = Math.min(e.clientX, window.innerWidth - 200);
      const y = Math.min(e.clientY, window.innerHeight - 180);
      contextMenu.style.left = `${Math.max(10, x)}px`;
      contextMenu.style.top = `${Math.max(10, y)}px`;
    }
  }

  document.addEventListener("click", e => {
    const trigger = e.target.closest(".conv-menu-trigger");
    if (trigger) {
      const btn = trigger.closest(".conversation");
      if (btn) openContextMenu(e, btn);
    }
  });

  document.addEventListener("contextmenu", e => {
    const btn = e.target.closest(".conversation");
    if (btn) openContextMenu(e, btn);
  });

  function updatePinnedSectionVisibility() {
    const pinnedList = document.getElementById("pinned-list");
    const pinnedSection = document.getElementById("pinned-section");
    if (pinnedList && pinnedSection) {
      const hasPinned = pinnedList.querySelectorAll(".conversation").length > 0;
      pinnedSection.hidden = !hasPinned;
    }
  }

  function updateArchivedCount() {
    const archivedList = document.getElementById("archived-list");
    const archivedCount = document.getElementById("archived-count");
    if (archivedList && archivedCount) {
      archivedCount.textContent = archivedList.querySelectorAll(".conversation").length;
    }
  }

  function unarchiveConversationInUI(kind, id) {
    const btn = findConversationButton(kind, id);
    if (!btn) return;
    if (btn.dataset.archived === "true") {
      btn.dataset.archived = "false";
      const targetList = kind === "user" ? document.getElementById("user-list") : document.getElementById("group-list");
      if (targetList) targetList.prepend(btn);
      updateArchivedCount();
    }
  }

  // Pin / Unpin
  if (ctxPinBtn) {
    ctxPinBtn.addEventListener("click", async () => {
      if (!contextTarget) return;
      const { kind, id, button } = contextTarget;
      const isPinned = button.dataset.pinned === "true";
      const endpoint = isPinned ? `/api/conversations/${kind}/${id}/unpin` : `/api/conversations/${kind}/${id}/pin`;
      closeContextMenu();

      try {
        const res = await fetch(endpoint, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Action failed.");

        button.dataset.pinned = isPinned ? "false" : "true";
        let pinBadge = button.querySelector(".pin-badge");
        if (!isPinned) {
          if (!pinBadge) {
            pinBadge = document.createElement("span");
            pinBadge.className = "pin-badge";
            pinBadge.title = "Pinned";
            pinBadge.textContent = "📌";
            const nameEl = button.querySelector(".conversation-name");
            if (nameEl) nameEl.after(pinBadge);
            else button.appendChild(pinBadge);
          }
          pinBadge.hidden = false;
          const pinnedList = document.getElementById("pinned-list");
          if (pinnedList) pinnedList.appendChild(button);
        } else {
          if (pinBadge) pinBadge.remove();
          const normalList = kind === "user" ? document.getElementById("user-list") : document.getElementById("group-list");
          if (normalList) normalList.appendChild(button);
        }
        updatePinnedSectionVisibility();
        showToast(isPinned ? "Conversation unpinned." : "Conversation pinned.");
      } catch (e) {
        showToast(e.message || "Failed to update pin.");
      }
    });
  }

  // Mute / Unmute
  if (ctxMuteBtn) {
    ctxMuteBtn.addEventListener("click", async () => {
      if (!contextTarget) return;
      const { kind, id, button } = contextTarget;
      const isMuted = button.dataset.muted === "true";
      const endpoint = isMuted ? `/api/conversations/${kind}/${id}/unmute` : `/api/conversations/${kind}/${id}/mute`;
      closeContextMenu();

      try {
        const res = await fetch(endpoint, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Action failed.");

        button.dataset.muted = isMuted ? "false" : "true";
        let muteInd = button.querySelector(".mute-indicator");
        if (!muteInd) {
          muteInd = document.createElement("span");
          muteInd.className = "mute-indicator";
          muteInd.id = `mute-${kind}-${id}`;
          muteInd.title = "Muted";
          muteInd.textContent = "🔇";
          const nameEl = button.querySelector(".conversation-name");
          if (nameEl) nameEl.after(muteInd);
          else button.appendChild(muteInd);
        }
        muteInd.hidden = isMuted;
        showToast(isMuted ? "Conversation unmuted." : "Conversation muted.");
      } catch (e) {
        showToast(e.message || "Failed to update mute.");
      }
    });
  }

  // Archive / Unarchive
  if (ctxArchiveBtn) {
    ctxArchiveBtn.addEventListener("click", async () => {
      if (!contextTarget) return;
      const { kind, id, button } = contextTarget;
      const isArchived = button.dataset.archived === "true";
      const endpoint = isArchived ? `/api/conversations/${kind}/${id}/unarchive` : `/api/conversations/${kind}/${id}/archive`;
      closeContextMenu();

      try {
        const res = await fetch(endpoint, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Action failed.");

        button.dataset.archived = isArchived ? "false" : "true";
        if (!isArchived) {
          button.dataset.pinned = "false";
          const pinBadge = button.querySelector(".pin-badge");
          if (pinBadge) pinBadge.remove();
          const archivedList = document.getElementById("archived-list");
          if (archivedList) archivedList.appendChild(button);
        } else {
          const normalList = kind === "user" ? document.getElementById("user-list") : document.getElementById("group-list");
          if (normalList) normalList.appendChild(button);
        }
        updatePinnedSectionVisibility();
        updateArchivedCount();
        showToast(isArchived ? "Conversation unarchived." : "Conversation archived.");
      } catch (e) {
        showToast(e.message || "Failed to archive/unarchive.");
      }
    });
  }

  // Mark as Read
  if (ctxMarkReadBtn) {
    ctxMarkReadBtn.addEventListener("click", async () => {
      if (!contextTarget) return;
      const { kind, id } = contextTarget;
      closeContextMenu();

      try {
        const res = await fetch(`/api/conversations/${kind}/${id}/read`, { method: "POST" });
        if (res.ok) {
          updateConversationUnreadBadge(kind, id, 0);
          showToast("Marked as read.");
        }
      } catch (e) {}
    });
  }

  // Collapsible Archived List
  const toggleArchivedBtn = document.getElementById("toggle-archived-btn");
  const archivedList = document.getElementById("archived-list");
  const archivedArrow = document.getElementById("archived-arrow");
  if (toggleArchivedBtn && archivedList) {
    toggleArchivedBtn.addEventListener("click", () => {
      archivedList.hidden = !archivedList.hidden;
      if (archivedArrow) archivedArrow.classList.toggle("open", !archivedList.hidden);
    });
  }

  // Notification Preferences Form
  const notifForm = document.getElementById("notification-preferences-form");
  if (notifForm) {
    notifForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById("save-notif-pref-btn");
      if (saveBtn) saveBtn.disabled = true;

      const browserVal = document.getElementById("pref-browser-notifications")?.checked ?? false;
      const soundVal = document.getElementById("pref-sound-notifications")?.checked ?? true;
      const muteVal = document.getElementById("pref-mute-all")?.checked ?? false;
      const previewVal = document.getElementById("pref-show-preview")?.checked ?? true;

      try {
        const res = await fetch("/api/notifications/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            browser_notifications_enabled: browserVal,
            sound_enabled: soundVal,
            mute_all: muteVal,
            show_message_preview: previewVal
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to save preferences.");

        window.notifPreferences = data;
        updateQuickSoundBtn();
        showToast("Notification preferences saved.");
        const settingsDialog = document.getElementById("profile-settings-dialog");
        if (settingsDialog) settingsDialog.close();
      } catch (err) {
        showToast(err.message || "Failed to save preferences.");
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }

  const testSoundBtn = document.getElementById("test-notification-sound-btn");
  if (testSoundBtn) {
    testSoundBtn.addEventListener("click", () => {
      playNotificationSound();
    });
  }

  const reqNotifBtn = document.getElementById("request-browser-notif-btn");
  if (reqNotifBtn) {
    reqNotifBtn.addEventListener("click", async () => {
      const perm = await requestBrowserNotificationPermission();
      if (perm === "granted") {
        const cb = document.getElementById("pref-browser-notifications");
        if (cb) cb.checked = true;
      }
    });
  }

  // Real-time socket events for conversation updates
  socket.on("conversation_preference_updated", data => {
    const btn = findConversationButton(data.conversation_type, data.conversation_id);
    if (!btn) return;
    if (typeof data.is_pinned !== "undefined") {
      btn.dataset.pinned = data.is_pinned ? "true" : "false";
    }
    if (typeof data.is_muted !== "undefined") {
      btn.dataset.muted = data.is_muted ? "true" : "false";
      const muteInd = document.getElementById(`mute-${data.conversation_type}-${data.conversation_id}`);
      if (muteInd) muteInd.hidden = !data.is_muted;
    }
    if (typeof data.is_archived !== "undefined") {
      btn.dataset.archived = data.is_archived ? "true" : "false";
    }
  });

  socket.on("conversation_unarchived", data => {
    unarchiveConversationInUI(data.conversation_type, data.conversation_id);
  });
})();
