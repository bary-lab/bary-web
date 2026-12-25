#!/usr/bin/env node
import {
  BARY_MCP_SERVER_NAME,
  BARY_MCP_SERVER_VERSION,
  BaryMcpServer,
  McpStreamFramingParser,
  formatMcpResponse,
} from '../dist/mcp/index.js';

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${BARY_MCP_SERVER_NAME} ${BARY_MCP_SERVER_VERSION}\n`);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    `${BARY_MCP_SERVER_NAME} v${BARY_MCP_SERVER_VERSION} — Zero-dependency MCP stdio server for Bary 3D\n` +
      `Usage: bary-mcp\n` +
      `Communicates via JSON-RPC 2.0 over stdin/stdout (NDJSON or Content-Length framing).\n`,
  );
  process.exit(0);
}

const server = new BaryMcpServer();
const parser = new McpStreamFramingParser();
let queue = Promise.resolve();

function writeStdout(chunk) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      process.stdout.off('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      process.stdout.off('error', onError);
      resolve();
    };
    process.stdout.once('error', onError);
    if (process.stdout.write(chunk)) {
      process.stdout.off('error', onError);
      resolve();
    } else {
      process.stdout.once('drain', onDrain);
    }
  });
}

function dispatchRaw(rawMessage) {
  queue = queue.then(async () => {
    const response = await server.handleMessage(rawMessage);
    if (response) {
      await writeStdout(formatMcpResponse(response, parser.detectedMode));
    }
  });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const msg of parser.feed(chunk)) {
    dispatchRaw(msg);
  }
});

process.stdin.on('end', () => {
  for (const msg of parser.flush()) {
    dispatchRaw(msg);
  }
  queue.then(
    () => {
      process.stdout.end(() => process.exit(0));
    },
    (err) => {
      process.stderr.write(`[bary-mcp] fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
});
