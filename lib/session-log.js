import { readFileSync, readdirSync, statSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { basename, join } from "node:path";

/**
 * DSH session-log access for dsh-knowledge phase 2.
 *
 * DSH persists each session as a JSONL log, by default compressed as a
 * CONCATENATION of independent Zstandard frames (checksummed header frame +
 * one frame per append batch). Node's one-shot `zstdDecompressSync` only
 * decodes the FIRST frame, so we re-implement the same frame scan DSH uses
 * (scanZstdFrames in dsh-session-persistence-jsonl) and decode frame by
 * frame, concatenating the plaintext.
 *
 * Layout: <root>/--<normalized-cwd>--/<encoded-session-id>/session.jsonl.zstd
 * First logical line is the SessionHeader ({ type: 'session', id, cwd, ... });
 * every following line is a SessionEvent JSON record.
 *
 * @module dsh-knowledge/session-log
 */

const ZSTD_MAGIC = 4247762216; // 0xFD2FB528 little-endian

/**
 * Locate complete Zstandard frames in a buffer (subset of DSH's
 * scanZstdFrames). Throws on structurally invalid frames.
 * @param buffer - complete bytes of the session artifact.
 * @returns array of { start, end } byte ranges.
 */
export function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) break; // torn tail — ignore
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`);
    }
    offset += 4;
    if (offset === buffer.length) break;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 24) !== 0) {
      throw new Error(`corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`);
    }
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) break;
    offset += remainingHeaderBytes;
    for (;;) {
      if (buffer.length - offset < 3) break;
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = blockHeader >>> 1 & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) {
        throw new Error(`corrupt Zstandard session log: reserved block type at byte ${offset - 3}`);
      }
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) break;
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) break;
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return frames;
}

/**
 * Decode a DSH session log file (zstd multi-frame or plain JSONL) to lines.
 * @param filePath - absolute path to session.jsonl[.zstd].
 * @returns array of parsed JSON records (header first).
 */
export function decodeSessionFile(filePath) {
  const buf = readFileSync(filePath);
  let text;
  const raw = buf.subarray(0, 4);
  if (raw.length === 4 && raw.readUInt32LE(0) === ZSTD_MAGIC) {
    const frames = scanZstdFrames(buf);
    if (frames.length === 0) throw new Error(`no complete zstd frames in ${filePath}`);
    text = frames.map((f) => zstdDecompressSync(buf.subarray(f.start, f.end)).toString("utf8")).join("");
  } else {
    text = buf.toString("utf8"); // plain jsonl fallback
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

/**
 * Find session log files under a sessions root, newest first.
 * @param sessionsRoot - DSH sessions directory (e.g. ~/.dsh/sessions).
 * @param limit - max entries to return.
 * @returns array of { id, file, mtimeMs, cwd, createdAt }.
 */
export function listSessionFiles(sessionsRoot, limit = 50) {
  const out = [];
  let projectDirs;
  try {
    projectDirs = readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    return out; // sessions root does not exist yet — no sessions
  }
  for (const projectDir of projectDirs) {
    if (!projectDir.isDirectory()) continue;
    const projectPath = join(sessionsRoot, projectDir.name);
    for (const sessDir of readdirSync(projectPath, { withFileTypes: true })) {
      if (!sessDir.isDirectory() || !sessDir.name.startsWith("session-")) continue;
      const sessPath = join(projectPath, sessDir.name);
      const file = readdirSync(sessPath).find((f) => f.startsWith("session.jsonl"));
      if (!file) continue;
      const filePath = join(sessPath, file);
      let mtimeMs;
      try {
        mtimeMs = statSync(filePath).mtimeMs;
      } catch {
        continue;
      }
      out.push({ id: sessDir.name, file: filePath, mtimeMs, project: projectDir.name });
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit);
}

/** Resolve the sessions root under the DSH home directory. */
export function sessionsRootPath() {
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE ?? "", ".dsh");
  return join(home, "sessions");
}

/**
 * Extract a readable transcript from a session log: user messages and
 * assistant text messages in order, with tool-call names inlined.
 * @param filePath - session log file.
 * @returns array of { role: 'user'|'assistant', text }.
 */
export function extractTranscript(filePath) {
  const records = decodeSessionFile(filePath);
  const out = [];
  for (const rec of records) {
    if (rec.type === "user/message") {
      const text = textFromContent(rec.data?.content);
      if (text) out.push({ role: "user", text });
    } else if (rec.type === "assistant/message") {
      const content = rec.data?.message?.content ?? [];
      const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (text) out.push({ role: "assistant", text });
    } else if (rec.type === "tool/call") {
      // inline tool calls for context (name only, not full arguments)
      const name = rec.data?.name;
      if (name) out.push({ role: "tool", text: `[tool: ${name}]` });
    }
  }
  return out;
}

function textFromContent(content) {
  if (!Array.isArray(content)) return "";
  return content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
}

/** Basename helper re-export for callers. */
export { basename };
