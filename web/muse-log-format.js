// Pure formatter for Codex `--json` JSONL lines stored in data/muse-runs/*.jsonl.

function formatTokenCount(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function simplifyShellCommand(cmd) {
  let s = String(cmd ?? "").trim();
  if (!s) return "";
  // Strip outer Windows PowerShell / pwsh / cmd / bash wrapper for readability.
  const psMatch = s.match(
    /^"?(?:[A-Za-z]:[\\/][^"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-[A-Za-z]+\s+)*-(?:Command|c)\s+([\s\S]+)$/i
  );
  if (psMatch) {
    s = psMatch[1].trim();
  } else {
    const shMatch = s.match(/^"?(?:\/usr\/bin\/|\/bin\/)?(?:bash|sh|zsh)"?\s+-l?c\s+([\s\S]+)$/i);
    if (shMatch) s = shMatch[1].trim();
  }
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1);
  }
  return s.trim();
}

export function shortenFilePath(filePath) {
  const s = String(filePath ?? "").replace(/\\/g, "/").trim();
  if (!s) return "";
  const projIdx = s.indexOf("/projects/");
  if (projIdx >= 0) {
    const rest = s.slice(projIdx + "/projects/".length);
    const slash = rest.indexOf("/");
    if (slash >= 0) return rest.slice(slash + 1);
  }
  const parts = s.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : s;
}

function unescapeJsonString(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function parseTruncatedCodexJson(trimmed) {
  // RunLogWriter truncates very long lines (e.g. large command_execution outputs), breaking JSON.
  const typeMatch = trimmed.match(/^\{"type":"([^"]+)"/);
  if (!typeMatch) return null;
  const evType = typeMatch[1];
  const idMatch = trimmed.match(/"id":"([^"]+)"/);
  const itemTypeMatch = trimmed.match(/"item":\{[^}]*"type":"([^"]+)"/);
  const itemId = idMatch ? idMatch[1] : "";
  const itemType = itemTypeMatch ? itemTypeMatch[1] : "";
  if (itemType === "command_execution") {
    const cmdMatch = trimmed.match(/"command":"((?:[^"\\]|\\.)*)"/);
    const outMatch = trimmed.match(/"aggregated_output":"((?:[^"\\]|\\.)*)/);
    const rawCommand = cmdMatch ? unescapeJsonString(cmdMatch[1]) : "";
    const partialOut = outMatch ? unescapeJsonString(outMatch[1]) : "";
    return {
      kind: "command",
      itemId,
      command: simplifyShellCommand(rawCommand) || "(명령)",
      rawCommand,
      output: partialOut,
      exitCode: null,
      inProgress: evType === "item.started",
      truncatedLine: true,
    };
  }
  if (itemType === "agent_message" || itemType === "reasoning") {
    const textMatch = trimmed.match(/"text":"((?:[^"\\]|\\.)*)/);
    return {
      kind: itemType === "reasoning" ? "reasoning" : "message",
      itemId,
      text: textMatch ? unescapeJsonString(textMatch[1]) : trimmed,
      truncatedLine: true,
    };
  }
  return null;
}

/**
 * Parses a single log line emitted by `codex exec --json`.
 * Returns a structured descriptor, or `null` when the line is plain text / non-Codex output.
 */
export function parseCodexLogEvent(text, stream = "stdout") {
  if (stream !== "stdout") return null;
  const trimmed = String(text ?? "").trim();
  if (!trimmed.startsWith("{")) return null;

  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return parseTruncatedCodexJson(trimmed);
  }
  if (!obj || typeof obj !== "object" || typeof obj.type !== "string") return null;

  const evType = obj.type;
  if (evType === "turn.started") {
    return { kind: "skip" };
  }
  if (evType === "thread.started") {
    const tid = typeof obj.thread_id === "string" ? obj.thread_id.slice(0, 8) : "";
    return { kind: "system", label: "세션 시작", detail: tid };
  }
  if (evType === "turn.completed") {
    const usage = obj.usage && typeof obj.usage === "object" ? obj.usage : null;
    const parts = [];
    if (usage) {
      if (typeof usage.input_tokens === "number") parts.push(`in ${formatTokenCount(usage.input_tokens)}`);
      if (typeof usage.output_tokens === "number") parts.push(`out ${formatTokenCount(usage.output_tokens)}`);
    }
    return { kind: "system", label: "턴 완료", detail: parts.join(" · ") };
  }
  if (evType === "turn.failed" || evType === "error") {
    const msg = obj.message || obj.error?.message || trimmed;
    return { kind: "error", text: String(msg) };
  }

  if (evType === "item.started" || evType === "item.completed" || evType === "item.updated") {
    const item = obj.item && typeof obj.item === "object" ? obj.item : null;
    if (!item) return { kind: "skip" };
    const itemId = typeof item.id === "string" ? item.id : "";
    const itemType = String(item.type || "");
    const inProgress = evType === "item.started" || item.status === "in_progress";

    if (itemType === "agent_message" || itemType === "message") {
      const msg = typeof item.text === "string" ? item.text.trim() : "";
      if (!msg) return { kind: "skip" };
      return { kind: "message", itemId, text: msg };
    }
    if (itemType === "reasoning") {
      const msg = typeof item.text === "string" ? item.text.trim() : "";
      if (!msg) return { kind: "skip" };
      return { kind: "reasoning", itemId, text: msg };
    }
    if (itemType === "command_execution") {
      const rawCommand = typeof item.command === "string" ? item.command : "";
      const exitCode = typeof item.exit_code === "number" ? item.exit_code : null;
      const output = typeof item.aggregated_output === "string" ? item.aggregated_output.replace(/\r\n/g, "\n") : "";
      return {
        kind: "command",
        itemId,
        command: simplifyShellCommand(rawCommand) || "(명령)",
        rawCommand,
        output,
        exitCode,
        inProgress,
        truncatedLine: false,
      };
    }
    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes)
        ? item.changes
            .filter((c) => c && typeof c === "object")
            .map((c) => ({
              kind: String(c.kind || "update"),
              path: shortenFilePath(c.path || ""),
            }))
        : [];
      return { kind: "file_change", itemId, changes, inProgress };
    }
    return {
      kind: "system",
      itemId,
      label: itemType || evType,
      detail: typeof item.text === "string" ? item.text.slice(0, 120) : "",
    };
  }

  return null;
}
