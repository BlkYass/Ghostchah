"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { encryptMsg, decryptMsg } from "../lib/crypto";

// ── Types ─────────────────────────────────────────────────────
type MsgType   = "text" | "audio" | "image";
type MsgStatus = "ok" | "fail";

interface Msg {
  id: string;
  sender: string;
  type: MsgType;
  plain?: string;      // decrypted text
  mediaUrl?: string;   // Cloudinary URL for audio/image
  status: MsgStatus;
  ts: number;
  me: boolean;
}

interface RawMsg {
  id: string;
  sender: string;
  type: MsgType;
  cipher?: string;
  mediaUrl?: string;
  ts: number;
}

// ── Helpers ───────────────────────────────────────────────────
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function genCode() {
  let s = "";
  for (let i = 0; i < 8; i++) { if (i === 4) s += "-"; s += CHARS[Math.floor(Math.random() * CHARS.length)]; }
  return s;
}
function genName() {
  const w = ["ANON","GHOST","NULL","VOID","ZERO","ROOT","CORE","NODE"];
  return w[Math.floor(Math.random() * w.length)] + Math.floor(1000 + Math.random() * 9000);
}
const fmt = (ts: number) => new Date(ts).toLocaleTimeString("en-GB", { hour12: false });
const POLL_MS = 1500;

const LOGO = `
 ████████╗███████╗██████╗ ███╗   ███╗
 ╚══██╔══╝██╔════╝██╔══██╗████╗ ████║
    ██║   █████╗  ██████╔╝██╔████╔██║
    ██║   ██╔══╝  ██╔══██╗██║╚██╔╝██║
    ██║   ███████╗██║  ██║██║ ╚═╝ ██║
    ╚═╝   ╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝
 ██████╗██╗  ██╗ █████╗ ████████╗
██╔════╝██║  ██║██╔══██╗╚══██╔══╝
██║     ███████║███████║   ██║
██║     ██╔══██║██╔══██║   ██║
╚██████╗██║  ██║██║  ██║   ██║
 ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝`.trim();

// ── Upload to Cloudinary ──────────────────────────────────────
async function uploadToCloudinary(
  blob: Blob,
  resourceType: "video" | "image",
  onProgress: (pct: number) => void
): Promise<string> {
  // Get config from our server (keeps upload preset server-side)
  const cfg = await fetch("/api/upload").then(r => r.json()) as { preset?: string; cloudName?: string; error?: string };
  if (cfg.error) throw new Error(cfg.error);

  const form = new FormData();
  form.append("file", blob);
  form.append("upload_preset", cfg.preset!);
  form.append("resource_type", resourceType);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => {
      if (xhr.status === 200) {
        const data = JSON.parse(xhr.responseText) as { secure_url: string };
        resolve(data.secure_url);
      } else {
        reject(new Error(`Cloudinary error ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.open("POST", `https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`);
    xhr.send(form);
  });
}

// ── Component ─────────────────────────────────────────────────
export default function App() {
  const [mounted, setMounted] = useState(false);
  const [myCode,  setMyCode]  = useState("");
  const [myName,  setMyName]  = useState("");
  const [alias,   setAlias]   = useState("");
  const [joinVal, setJoinVal] = useState("");
  const [joinErr, setJoinErr] = useState("");
  const [copied,  setCopied]  = useState(false);

  const [screen,   setScreen]   = useState<"lobby"|"room">("lobby");
  const [room,     setRoom]     = useState("");
  const [msgs,     setMsgs]     = useState<Msg[]>([]);
  const [txt,      setTxt]      = useState("");
  const [sending,  setSending]  = useState(false);
  const [conn,     setConn]     = useState<"connecting"|"on"|"err">("connecting");
  const [err,      setErr]      = useState("");
  const [lightbox, setLightbox] = useState<string | null>(null);

  // Recording state
  const [recording,   setRecording]   = useState(false);
  const [uploadPct,   setUploadPct]   = useState<number | null>(null);
  const [uploadLabel, setUploadLabel] = useState("");

  const pollRef    = useRef<ReturnType<typeof setInterval> | null>(null);
  const sinceRef   = useRef(0);
  const seenRef    = useRef(new Set<string>());
  const bottomRef  = useRef<HTMLDivElement>(null);
  const inputRef   = useRef<HTMLInputElement>(null);
  const nameRef    = useRef("");
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const code = genCode(); const name = genName();
    setMyCode(code); setMyName(name); nameRef.current = name; setMounted(true);
  }, []);
  useEffect(() => { nameRef.current = alias.trim() || myName; }, [alias, myName]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs]);
  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const name = alias.trim() || myName;

  // ── Post a message to the server ──────────────────────────
  const postMsg = useCallback(async (payload: {
    room: string; sender: string; type: MsgType;
    cipher?: string; mediaUrl?: string;
  }) => {
    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, ts: Date.now() }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(d.error || `Error ${res.status}`);
    }
  }, []);

  // ── Decrypt and add incoming messages ─────────────────────
  const addMessages = useCallback(async (raw: RawMsg[], currentRoom: string) => {
    for (const m of raw) {
      if (seenRef.current.has(m.id)) continue;
      seenRef.current.add(m.id);
      if (m.ts > sinceRef.current) sinceRef.current = m.ts;
      const isMe = m.sender === nameRef.current;

      if (m.type === "text" && m.cipher) {
        let plain: string; let status: MsgStatus = "ok";
        try { plain = await decryptMsg(m.cipher, currentRoom); }
        catch { plain = "[decrypt failed]"; status = "fail"; }
        setMsgs(p => [...p, { id: m.id, sender: m.sender, type: "text", plain, status, ts: m.ts, me: isMe }]);
      } else if ((m.type === "audio" || m.type === "image") && m.mediaUrl) {
        setMsgs(p => [...p, { id: m.id, sender: m.sender, type: m.type, mediaUrl: m.mediaUrl, status: "ok", ts: m.ts, me: isMe }]);
      }
    }
  }, []);

  // ── Polling ───────────────────────────────────────────────
  const startPolling = useCallback((currentRoom: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    const poll = async () => {
      try {
        const res = await fetch(`/api/messages?room=${currentRoom}&since=${sinceRef.current}`);
        if (!res.ok) { setConn("err"); return; }
        const data = await res.json() as { messages: RawMsg[] };
        setConn("on");
        if (data.messages?.length > 0) await addMessages(data.messages, currentRoom);
      } catch { setConn("err"); }
    };
    poll();
    pollRef.current = setInterval(poll, POLL_MS);
  }, [addMessages]);

  // ── Join room ──────────────────────────────────────────────
  const joinRoom = useCallback(async (code: string) => {
    const c = code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
    if (c.length < 4) { setJoinErr("Code too short."); return; }
    if (pollRef.current) clearInterval(pollRef.current);
    sinceRef.current = 0; seenRef.current = new Set();
    setRoom(c); setMsgs([]); setScreen("room"); setConn("connecting"); setErr("");
    try {
      const cipher = await encryptMsg(`${nameRef.current} joined`, c);
      await postMsg({ room: c, sender: "SYS", type: "text", cipher });
    } catch { /* silent */ }
    startPolling(c);
  }, [postMsg, startPolling]);

  // ── Send text ──────────────────────────────────────────────
  async function sendText() {
    const t = txt.trim();
    if (!t || t.length > 900 || sending) return;
    setSending(true); setTxt(""); setErr("");
    try {
      const cipher = await encryptMsg(t, room);
      await postMsg({ room, sender: nameRef.current, type: "text", cipher });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Send failed");
    } finally { setSending(false); inputRef.current?.focus(); }
  }

  // ── Record & send audio ────────────────────────────────────
  async function toggleRecording() {
    if (recording) {
      mediaRecRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      // Use webm if supported, fallback to mp4
      const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
      const rec = new MediaRecorder(stream, { mimeType });
      mediaRecRef.current = rec;

      rec.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        setRecording(false);
        const blob = new Blob(chunks, { type: mimeType });
        if (blob.size < 1000) return; // too short
        try {
          setUploadLabel("uploading audio…");
          setUploadPct(0);
          const url = await uploadToCloudinary(blob, "video", p => setUploadPct(p));
          setUploadPct(null); setUploadLabel("");
          await postMsg({ room, sender: nameRef.current, type: "audio", mediaUrl: url });
        } catch (e: unknown) {
          setUploadPct(null); setUploadLabel("");
          setErr(e instanceof Error ? e.message : "Audio upload failed");
        }
      };

      rec.start();
      setRecording(true);
    } catch {
      setErr("Microphone access denied.");
    }
  }

  // ── Pick & send image ──────────────────────────────────────
  async function handleImagePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!fileInputRef.current) return;
    fileInputRef.current.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setErr("Image too large (max 10MB)"); return; }
    try {
      setUploadLabel("uploading image…");
      setUploadPct(0);
      const url = await uploadToCloudinary(file, "image", p => setUploadPct(p));
      setUploadPct(null); setUploadLabel("");
      await postMsg({ room, sender: nameRef.current, type: "image", mediaUrl: url });
    } catch (e: unknown) {
      setUploadPct(null); setUploadLabel("");
      setErr(e instanceof Error ? e.message : "Image upload failed");
    }
  }

  // ── Play audio ─────────────────────────────────────────────
  function playAudio(url: string) {
    new Audio(url).play().catch(() => setErr("Could not play audio."));
  }

  function leave() {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null; sinceRef.current = 0; seenRef.current = new Set();
    mediaRecRef.current?.stop();
    setScreen("lobby"); setRoom(""); setMsgs([]); setConn("connecting"); setErr("");
    setRecording(false); setUploadPct(null);
  }

  function copy() {
    navigator.clipboard.writeText(myCode).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  }

  // ── SSR blank shell ───────────────────────────────────────
  if (!mounted) return (
    <div className="shell">
      <div className="topbar">
        <span className="topbar-brand">TERMCHAT</span>
        <div className="topbar-right"><span><span className="dot" />BOOTING…</span></div>
      </div>
    </div>
  );

  // ── LOBBY ─────────────────────────────────────────────────
  if (screen === "lobby") return (
    <div className="shell">
      <div className="topbar">
        <span className="topbar-brand">TERMCHAT</span>
        <div className="topbar-right"><span><span className="dot" />STANDBY</span></div>
      </div>
      <div className="lobby">
        <pre className="logo" aria-hidden>{LOGO}</pre>

        <div className="card">
          <div className="card-title">// <span>IDENTITY</span></div>
          <div className="label">DISPLAY NAME (optional)</div>
          <div className="irow">
            <span className="ipfx">$</span>
            <input className="inp" placeholder={myName} value={alias} maxLength={20}
              onChange={e => setAlias(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ""))} />
          </div>
          <div className="hint">You will appear as <span className="ok">{name}</span></div>
        </div>

        <div className="card">
          <div className="card-title">// <span>CREATE ROOM</span></div>
          <div className="label">YOUR ROOM CODE — share this to invite others</div>
          <div className="codebox">
            <span className="codeval">{myCode}</span>
            <button className="copybtn" onClick={copy}>{copied ? "✓ COPIED" : "COPY"}</button>
          </div>
          <div className="hint" style={{ marginBottom: 14 }}>
            <span className="h">◆</span> Send via WhatsApp, SMS, email, etc.<br />
            <span className="h">◆</span> Text is <span className="ok">AES-256-GCM encrypted</span> end-to-end.<br />
            <span className="h">◆</span> Audio &amp; images stored on Cloudinary (free).<br />
            <span className="h">◆</span> <span className="er">History kept 7 days · No accounts needed.</span>
          </div>
          <button className="btn" onClick={() => joinRoom(myCode)}>▶ OPEN ROOM</button>
        </div>

        <div className="sep">OR JOIN EXISTING</div>

        <div className="card">
          <div className="card-title">// <span>JOIN ROOM</span></div>
          <div className="label">ENTER ROOM CODE</div>
          <div className="irow">
            <span className="ipfx">$</span>
            <input className="inp" placeholder="XXXX-XXXX" value={joinVal} maxLength={9}
              onChange={e => { setJoinErr(""); setJoinVal(e.target.value.toUpperCase()); }}
              onKeyDown={e => e.key === "Enter" && joinRoom(joinVal)} />
          </div>
          {joinErr && <div className="hint" style={{ marginBottom: 10 }}><span className="er">{joinErr}</span></div>}
          <button className="btn ghost" onClick={() => joinRoom(joinVal)} disabled={joinVal.length < 4}>
            ▶ JOIN ROOM
          </button>
        </div>
      </div>
    </div>
  );

  // ── CHAT ROOM ─────────────────────────────────────────────
  return (
    <div className="shell">
      {/* Lightbox */}
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="full size" onClick={e => e.stopPropagation()} />
          <button className="lightbox-close" onClick={() => setLightbox(null)}>✕ CLOSE</button>
        </div>
      )}

      <div className="topbar">
        <span className="topbar-brand">TERMCHAT</span>
        <div className="topbar-right">
          <span className="enc">✦ E2E</span>
          <span>
            <span className={`dot${conn === "on" ? " on" : conn === "err" ? " err" : ""}`} />
            {conn === "on" ? "LIVE" : conn === "err" ? "ERROR" : "CONNECTING…"}
          </span>
        </div>
      </div>

      <div className="chat">
        <div className="chatheader">
          <div className="room-info">
            <span className="room-lbl">ROOM CODE</span>
            <span className="room-code">{room}</span>
          </div>
          <div className="room-right">
            <span className="hint">as <span className="ok">{name}</span></span>
            <button className="leavebtn" onClick={leave}>✕ LEAVE</button>
          </div>
        </div>

        {err && <div className="errbanner">⚠ {err}</div>}

        {uploadPct !== null && (
          <div className="infobanner">
            <div className="upload-progress">
              <span>{uploadLabel}</span>
              <div className="progress-bar-wrap">
                <div className="progress-bar" style={{ width: `${uploadPct}%` }} />
              </div>
              <span>{uploadPct}%</span>
            </div>
          </div>
        )}

        <div className="msglist">
          <div className="sysmsg">
            <span className="sym">◉</span>
            Room <span style={{ color: "var(--g)" }}>{room}</span> · text encrypted · audio &amp; images via Cloudinary
          </div>

          {msgs.map(m => {
            if (m.sender === "SYS") return (
              <div key={m.id} className="sysmsg">
                <span className="sym">◈</span>{m.plain}
              </div>
            );
            return (
              <div key={m.id} className="msgrow">
                <div className="msgmeta">
                  <span className={`who${m.me ? " me" : ""}`}>{m.sender}</span>
                  <span className="ts">{fmt(m.ts)}</span>
                </div>

                {m.type === "text" && (
                  <div className={["msgbody", m.me ? "me" : "", m.status === "fail" ? "fail" : ""].filter(Boolean).join(" ")}>
                    {m.plain}
                  </div>
                )}

                {m.type === "image" && m.mediaUrl && (
                  <img
                    className="msg-image"
                    src={m.mediaUrl}
                    alt="shared image"
                    onClick={() => setLightbox(m.mediaUrl!)}
                    loading="lazy"
                  />
                )}

                {m.type === "audio" && m.mediaUrl && (
                  <div className="msg-audio">
                    <button className="audio-play" onClick={() => playAudio(m.mediaUrl!)}>
                      ▶ PLAY
                    </button>
                    <span className="audio-label">voice note</span>
                  </div>
                )}
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        {/* Hidden file input */}
        <input ref={fileInputRef} type="file" accept="image/*" style={{ display: "none" }}
          onChange={handleImagePick} />

        <div className="inputbar">
          <span className="inputpfx">{name}@{room}:~$</span>
          <input ref={inputRef} className="msginp"
            placeholder="message…"
            value={txt} autoComplete="off" maxLength={900}
            disabled={sending || conn === "err"}
            onChange={e => setTxt(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") sendText(); }}
          />
          {/* Image button */}
          <button className="mediabtn" title="Send image"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadPct !== null}>
            🖼
          </button>
          {/* Audio record button */}
          <button
            className={`mediabtn${recording ? " recording" : ""}`}
            title={recording ? "Stop recording" : "Record voice note"}
            onClick={toggleRecording}
            disabled={uploadPct !== null}>
            {recording ? "⏹" : "🎙"}
          </button>
          <button className="sendbtn"
            disabled={!txt.trim() || sending || conn === "err"}
            onClick={sendText}>
            SEND ↵
          </button>
        </div>
      </div>
    </div>
  );
}
