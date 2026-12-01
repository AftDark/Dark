const state = {
  models: [],
  defaultModel: "llama3.2:3b",
  threads: [],
  activeThreadId: null,
  streaming: false,
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

function esc(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function activeThread() {
  return state.threads.find((t) => t.id === state.activeThreadId) || null;
}

async function bootstrap() {
  const data = await api("/api/bootstrap");
  state.models = data.models || [];
  state.defaultModel = data.default_model || "llama3.2:3b";
  state.threads = data.threads || [];
  if (state.activeThreadId && !activeThread()) {
    state.activeThreadId = state.threads[0]?.id || null;
  }
  render();
}

function render() {
  renderModelSelect();
  renderThreads();
  renderMessages();
}

function renderModelSelect() {
  const sel = document.getElementById("model-select");
  const t = activeThread();
  const current = t?.model || state.defaultModel;
  const options = state.models.includes(current) ? state.models : [current, ...state.models];
  sel.innerHTML = options
    .map((m) => `<option value="${esc(m)}" ${m === current ? "selected" : ""}>${esc(m)}</option>`)
    .join("");
}

function renderThreads() {
  const list = document.getElementById("thread-list");
  if (!state.threads.length) {
    list.innerHTML = `<div style="color:var(--muted);font-size:12.5px;padding:6px 4px;">No conversations yet.</div>`;
    return;
  }
  list.innerHTML = state.threads
    .map(
      (t) => `
      <div class="thread-item ${t.id === state.activeThreadId ? "active" : ""}" data-tid="${esc(t.id)}">
        <span class="thread-title">${esc(t.title)}</span>
        <button class="del-btn" data-del="${esc(t.id)}" title="Delete chat">✕</button>
      </div>
    `
    )
    .join("");

  list.querySelectorAll(".thread-item").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.dataset.del) return;
      state.activeThreadId = el.dataset.tid;
      render();
    });
  });

  list.querySelectorAll("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await api(`/api/threads/${btn.dataset.del}`, { method: "DELETE" });
      if (state.activeThreadId === btn.dataset.del) state.activeThreadId = null;
      await bootstrap();
    });
  });
}

function renderSources(sources) {
  if (!sources || !sources.length) return "";
  return `
    <div class="sources">
      ${sources
        .map((s) =>
          s.url
            ? `<a class="source-link" href="${esc(s.url)}" target="_blank" rel="noopener">Source: ${esc(s.title)}</a>`
            : `<span class="source-link">Source: ${esc(s.title)}</span>`
        )
        .join("")}
    </div>
  `;
}

function renderMessages() {
  const t = activeThread();
  const welcome = document.getElementById("welcome");
  const container = document.getElementById("messages");
  const chatArea = document.getElementById("chat-area");

  if (!t || !t.messages.length) {
    welcome.classList.remove("hidden");
    container.innerHTML = "";
    return;
  }

  welcome.classList.add("hidden");
  container.innerHTML = t.messages
    .map(
      (m) => `
      <div class="msg ${m.role}">
        ${m.status ? `<div class="msg-status">${esc(m.status)}</div>` : ""}
        <div class="bubble">${esc(m.content)}</div>
        ${renderSources(m.sources)}
      </div>
    `
    )
    .join("");
  chatArea.scrollTop = chatArea.scrollHeight;
}

async function createThread() {
  const model = document.getElementById("model-select").value || state.defaultModel;
  const thread = await api("/api/threads", {
    method: "POST",
    body: JSON.stringify({ model }),
  });
  state.threads.unshift(thread);
  state.activeThreadId = thread.id;
  render();
  return thread;
}

async function sendPrompt(text) {
  if (!text || state.streaming) return;
  state.streaming = true;
  document.getElementById("btn-send").disabled = true;

  let t = activeThread();
  if (!t) {
    t = await createThread();
  }

  document.getElementById("welcome").classList.add("hidden");
  const container = document.getElementById("messages");
  const chatArea = document.getElementById("chat-area");

  const userDiv = document.createElement("div");
  userDiv.className = "msg user";
  userDiv.innerHTML = `<div class="bubble">${esc(text)}</div>`;
  container.appendChild(userDiv);

  const aiDiv = document.createElement("div");
  aiDiv.className = "msg assistant";
  aiDiv.innerHTML = `
    <div class="msg-status" id="live-status">Thinking...</div>
    <div class="bubble" id="live-bubble">...</div>
    <div id="live-sources"></div>
  `;
  container.appendChild(aiDiv);
  chatArea.scrollTop = chatArea.scrollHeight;

  const statusEl = aiDiv.querySelector("#live-status");
  const bubbleEl = aiDiv.querySelector("#live-bubble");
  const sourcesEl = aiDiv.querySelector("#live-sources");
  let fullText = "";

  try {
    const model = document.getElementById("model-select").value || state.defaultModel;
    const res = await fetch(`/api/threads/${t.id}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, model }),
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() || "";

      for (const evt of events) {
        if (!evt.startsWith("data: ")) continue;
        const payload = JSON.parse(evt.slice(6));
        if (payload.type === "status") {
          statusEl.textContent = payload.status;
        } else if (payload.type === "sources") {
          sourcesEl.innerHTML = renderSources(payload.sources);
        } else if (payload.type === "token") {
          if (!fullText) bubbleEl.textContent = "";
          fullText += payload.token;
          bubbleEl.textContent = fullText;
          chatArea.scrollTop = chatArea.scrollHeight;
        } else if (payload.type === "error") {
          bubbleEl.textContent = `[Error: ${payload.error}]`;
        } else if (payload.type === "done" && payload.thread) {
          const idx = state.threads.findIndex((item) => item.id === payload.thread.id);
          if (idx >= 0) state.threads[idx] = payload.thread;
        }
      }
    }
  } catch (err) {
    bubbleEl.textContent = `[Connection error: ${err.message}]`;
  } finally {
    state.streaming = false;
    document.getElementById("btn-send").disabled = false;
    render();
  }
}

document.getElementById("btn-new-chat").addEventListener("click", async () => {
  await createThread();
});

document.getElementById("model-select").addEventListener("change", async (e) => {
  const t = activeThread();
  if (!t) return;
  const updated = await api(`/api/threads/${t.id}/settings`, {
    method: "POST",
    body: JSON.stringify({ model: e.target.value }),
  });
  const idx = state.threads.findIndex((item) => item.id === updated.id);
  if (idx >= 0) state.threads[idx] = updated;
});

document.querySelectorAll(".starter-btn").forEach((btn) => {
  btn.addEventListener("click", () => sendPrompt(btn.dataset.prompt));
});

document.getElementById("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("prompt-input");
  const text = input.value.trim();
  if (!text || state.streaming) return;
  input.value = "";
  await sendPrompt(text);
});

document.getElementById("prompt-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    document.getElementById("chat-form").requestSubmit();
  }
});

bootstrap();
