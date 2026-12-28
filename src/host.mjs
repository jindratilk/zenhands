/* Native messaging host. Zen starts this when the add-on loads and stops it when Zen quits.
 * It passes messages between the add-on (stdin/stdout) and local clients (a private Unix socket). No network port.
 * `zenhands setup` copies this file on its own, so it must not import anything else from the package. */
import { createServer } from "node:net";
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const runDir = join(dirname(fileURLToPath(import.meta.url)), "run");
const socketPath = join(runDir, `${process.pid}.sock`);
const MAX_TO_BROWSER = 1024 * 1024; // the browser drops the connection above this

const clients = new Map();
let nextClient = 1;

function toBrowser(message) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > MAX_TO_BROWSER) return false;
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
  return true;
}

let pending = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4) {
    const length = pending.readUInt32LE(0);
    if (pending.length < 4 + length) return;
    const { client, ...message } = JSON.parse(pending.subarray(4, 4 + length).toString());
    pending = pending.subarray(4 + length);
    clients.get(client)?.write(JSON.stringify(message) + "\n");
  }
});

const quit = () => {
  try {
    unlinkSync(socketPath);
  } catch {}
  process.exit(0);
};
process.stdin.on("end", quit);
process.on("SIGTERM", quit);
process.on("SIGINT", quit);

mkdirSync(runDir, { recursive: true, mode: 0o700 });
chmodSync(runDir, 0o700); // only this user can reach the socket

createServer(socket => {
  const client = nextClient++;
  clients.set(client, socket);
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      if (message.restart) quit(); // the add-on starts the new version right away
      if (!toBrowser({ ...message, client })) socket.write(JSON.stringify({ id: message.id, error: "That input is over 1 MB. Send it in smaller parts." }) + "\n");
    }
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    clients.delete(client);
    toBrowser({ client, closed: true });
  });
}).listen(socketPath);
