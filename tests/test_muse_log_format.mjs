import test from "node:test";
import assert from "node:assert/strict";
import { parseCodexLogEvent, simplifyShellCommand, shortenFilePath } from "../web/muse-log-format.js";

test("simplifyShellCommand strips Windows PowerShell and bash wrappers", () => {
  const ps = '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'git status --short\'';
  assert.equal(simplifyShellCommand(ps), "git status --short");
  const sh = '/bin/bash -lc "pytest -q"';
  assert.equal(simplifyShellCommand(sh), "pytest -q");
});

test("shortenFilePath strips workspace projects prefix", () => {
  assert.equal(
    shortenFilePath("C:\\Users\\jun\\AgentWorkspace\\projects\\nest-hub\\web\\app.js"),
    "web/app.js"
  );
});

test("parseCodexLogEvent parses agent_message, command_execution, file_change, turn.completed", () => {
  const msgLine = JSON.stringify({
    type: "item.completed",
    item: { id: "item_0", type: "agent_message", text: "테스트를 실행하겠습니다." },
  });
  assert.deepEqual(parseCodexLogEvent(msgLine), {
    kind: "message",
    itemId: "item_0",
    text: "테스트를 실행하겠습니다.",
  });

  const cmdLine = JSON.stringify({
    type: "item.completed",
    item: {
      id: "item_1",
      type: "command_execution",
      command: '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'py -m unittest\'',
      aggregated_output: "OK\r\n",
      exit_code: 0,
      status: "completed",
    },
  });
  const parsedCmd = parseCodexLogEvent(cmdLine);
  assert.equal(parsedCmd.kind, "command");
  assert.equal(parsedCmd.itemId, "item_1");
  assert.equal(parsedCmd.command, "py -m unittest");
  assert.equal(parsedCmd.exitCode, 0);
  assert.equal(parsedCmd.inProgress, false);
  assert.equal(parsedCmd.output, "OK\n");

  const fcLine = JSON.stringify({
    type: "item.completed",
    item: {
      id: "item_2",
      type: "file_change",
      changes: [{ path: "C:\\Users\\jun\\AgentWorkspace\\projects\\nest-hub\\server.py", kind: "update" }],
      status: "completed",
    },
  });
  assert.deepEqual(parseCodexLogEvent(fcLine), {
    kind: "file_change",
    itemId: "item_2",
    changes: [{ kind: "update", path: "server.py" }],
    inProgress: false,
  });

  const turnDone = JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 1756929, output_tokens: 8675 },
  });
  assert.deepEqual(parseCodexLogEvent(turnDone), {
    kind: "system",
    label: "턴 완료",
    detail: "in 1.8M · out 8.7K",
  });

  assert.deepEqual(parseCodexLogEvent(JSON.stringify({ type: "turn.started" })), { kind: "skip" });
  assert.equal(parseCodexLogEvent("plain stdout line"), null);
  assert.equal(parseCodexLogEvent(msgLine, "stderr"), null);
});

test("parseCodexLogEvent recovers truncated command_execution JSONL lines", () => {
  const truncated =
    '{"type":"item.completed","item":{"id":"item_9","type":"command_execution","command":"\\"powershell.exe\\" -Command \'Get-Content a.txt\'","aggregated_output":"line1\\nline2';
  const parsed = parseCodexLogEvent(truncated);
  assert.equal(parsed.kind, "command");
  assert.equal(parsed.itemId, "item_9");
  assert.equal(parsed.command, "Get-Content a.txt");
  assert.equal(parsed.truncatedLine, true);
  assert.equal(parsed.output, "line1\nline2");
});
