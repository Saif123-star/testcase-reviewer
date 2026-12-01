/**
 * Minimal MCP client over Streamable HTTP (JSON-RPC 2.0), enough for scripts to call read-only tools
 * on a local MCP server such as the Figma desktop Dev Mode server (http://127.0.0.1:3845/mcp).
 * Handles JSON and text/event-stream responses and the Mcp-Session-Id header.
 */
import fs from "node:fs";
import path from "node:path";

const PROTOCOL_VERSION = "2025-06-18";

export class McpError extends Error {
  constructor(message, { code, data } = {}) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** Parse a text/event-stream body into the JSON-RPC messages it carries. */
export function parseSseMessages(body) {
  const messages = [];
  for (const event of String(body || "").split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      /* keep-alive or partial event */
    }
  }
  return messages;
}

export async function connectMcp(url, { timeoutMs = 60000, connectTimeoutMs = 4000, clientName = "top-sdd-workflow" } = {}) {
  let sessionId = null;
  let protocolVersion = PROTOCOL_VERSION;
  let nextId = 1;

  async function post(message, timeout) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (message.method !== "initialize") headers["MCP-Protocol-Version"] = protocolVersion;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(timeout),
    });
    const sid = response.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    if (response.status === 401) {
      throw new McpError("HTTP 401: this MCP server requires sign-in. Scripts need the Figma desktop Dev Mode server (no sign-in); set FIGMA_MCP_URL to it.");
    }
    if (message.id == null) return null;
    if (!response.ok) {
      throw new McpError(`MCP ${message.method} failed: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    }
    const type = response.headers.get("content-type") || "";
    const body = await response.text();
    const messages = type.includes("text/event-stream") ? parseSseMessages(body) : [JSON.parse(body)];
    const reply = messages.find((m) => m && m.id === message.id);
    if (!reply) throw new McpError(`MCP ${message.method}: no response for request ${message.id}`);
    if (reply.error) throw new McpError(`MCP ${message.method}: ${reply.error.message}`, reply.error);
    return reply.result;
  }

  const request = (method, params, timeout = timeoutMs) => post({ jsonrpc: "2.0", id: nextId++, method, params }, timeout);

  const init = await request(
    "initialize",
    { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: clientName, version: "1.0.0" } },
    connectTimeoutMs,
  );
  protocolVersion = init?.protocolVersion || PROTOCOL_VERSION;
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, connectTimeoutMs);
  const tools = (await request("tools/list", {}))?.tools || [];

  return {
    serverInfo: init?.serverInfo || {},
    tools,
    /** Name of the first tool that exists, for servers that renamed tools across versions. */
    findTool(...names) {
      return names.find((name) => tools.some((tool) => tool.name === name)) || null;
    },
    /** Arguments filtered to what the tool's input schema declares (desktop and remote servers differ). */
    argsFor(name, args) {
      const props = tools.find((tool) => tool.name === name)?.inputSchema?.properties;
      if (!props) return args;
      return Object.fromEntries(Object.entries(args).filter(([key, value]) => value !== undefined && key in props));
    },
    async callTool(name, args) {
      const result = await request("tools/call", { name, arguments: args });
      if (result?.isError) {
        const text = (result.content || []).map((part) => part.text || "").join(" ").trim();
        throw new McpError(`${name}: ${text || "tool returned an error"}`);
      }
      return result?.content || [];
    },
    async close() {
      if (!sessionId) return;
      try {
        await fetch(url, { method: "DELETE", headers: { "Mcp-Session-Id": sessionId }, signal: AbortSignal.timeout(2000) });
      } catch {
        /* server may not support session termination */
      }
    },
  };
}

/** URL of a named server in a VS Code .vscode/mcp.json (the workflow's copy, then the parent workspace's). */
export function mcpServerUrl(workflowRoot, serverName) {
  const files = [
    path.join(workflowRoot, ".vscode", "mcp.json"),
    path.join(workflowRoot, "..", ".vscode", "mcp.json"),
    path.join(workflowRoot, ".mcp.json"),
    path.join(workflowRoot, "..", ".mcp.json"),
  ];
  for (const file of files) {
    try {
      const config = JSON.parse(fs.readFileSync(file, "utf8"));
      const url = config?.servers?.[serverName]?.url || config?.mcpServers?.[serverName]?.url;
      if (url) return url;
    } catch {
      /* missing or not JSON */
    }
  }
  return null;
}
