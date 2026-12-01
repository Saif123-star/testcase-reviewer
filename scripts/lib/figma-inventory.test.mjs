import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildInventory, designContextTexts, matchRequirements, parseMetadataXml, similarity } from "./figma-inventory.mjs";
import { connectMcp, McpError, mcpServerUrl, parseSseMessages } from "./mcp-client.mjs";
import { snapshotFigma } from "./figma-snapshot.mjs";

// Shapes follow real Figma Dev Mode MCP output: get_metadata XML (instances self-closing, renamed text layers)
// and get_design_context code (data-node-id on the <p>, or on a wrapper <div> around id-less runs).
const METADATA = `<frame id="1:1" name="Customer - Add" x="0" y="0" width="1920" height="1080">
  <frame id="1:2" name="Header" x="0" y="0" width="1920" height="60">
    <text id="1:3" name="Somchai" x="0" y="0" width="80" height="20" />
  </frame>
  <frame id="1:10" name="Main Content" x="0" y="60" width="1920" height="900">
    <frame id="1:11" name="Card" x="0" y="0" width="900" height="400">
      <frame id="1:12" name="Heading 3" x="0" y="0" width="300" height="24">
        <text id="1:13" name="Customer Info" x="0" y="0" width="300" height="24" />
      </frame>
      <frame id="1:14" name="Field" x="0" y="40" width="300" height="60">
        <text id="1:15" name="Label" x="0" y="0" width="100" height="20" />
        <frame id="1:16" name="Input" x="0" y="24" width="300" height="36" />
      </frame>
      <frame id="1:17" name="Field" x="320" y="40" width="300" height="60">
        <text id="1:18" name="Type" x="0" y="0" width="100" height="20" />
      </frame>
      <frame id="1:30" name="Frame 99" x="0" y="300" width="900" height="40" hidden="true">
        <text id="1:31" name="Assign Staff" x="0" y="0" width="100" height="20" />
      </frame>
    </frame>
    <frame id="1:20" name="Card" x="0" y="420" width="900" height="300">
      <frame id="1:21" name="Heading 3" x="0" y="0" width="300" height="24">
        <text id="1:22" name="Contact Details" x="0" y="0" width="300" height="24" />
      </frame>
      <text id="1:23" name="Add" x="800" y="0" width="40" height="20" />
      <instance id="1:24" name="action button" x="800" y="260" width="120" height="36" />
    </frame>
    <frame id="1:40" name="Frame 12" x="0" y="860" width="1920" height="40">
      <text id="1:41" name="Copyright © 2026 Toyota" x="0" y="0" width="300" height="20" />
    </frame>
  </frame>
</frame>`;

const DESIGN = `const img = "https://www.figma.com/api/mcp/asset/x.svg";
export default function Screen() {
  return (
    <div className="flex" data-node-id="1:1" data-name="Customer - Add">
      <p className="text-[13px]" data-node-id="1:3">Somchai</p>
      <p className="font-['Prompt:SemiBold'] text-[16px]" data-node-id="1:13">Customer Info</p>
      <div className="text-[0px]" data-node-id="1:15">
        <p className="font-['Prompt:Regular'] text-[14px]">
          <span>{\`First\`}</span>
          <span>{\` \`}</span>
          <span>Name *</span>
        </p>
      </div>
      <p className="text-[14px]" data-node-id="1:18">Custmer Type</p>
      <p className="font-['Prompt:SemiBold'] text-[16px]" data-node-id="1:22">Contact Details</p>
      <p data-node-id="1:23">Add</p>
      <div data-node-id="1:24" data-name="action button"><p data-node-id="I1:24;5:6">Save &amp; Close</p></div>
      <p data-node-id="1:41">Copyright © 2026 Toyota</p>
    </div>
  );
}`;

test("mcpServerUrl reads the workspace root mcpServers config", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-config-"));
  fs.writeFileSync(
    path.join(root, ".mcp.json"),
    JSON.stringify({ mcpServers: { "tops-figma-server": { url: "https://mcp.figma.com/mcp" } } }),
  );

  assert.equal(mcpServerUrl(root, "tops-figma-server"), "https://mcp.figma.com/mcp");
});

test("parses get_metadata XML into a tree with hidden flags and decoded names", () => {
  const tree = parseMetadataXml(`<frame id="1:1" name="A &amp; B"><text id="1:2" name="x" hidden="true" /><instance id="1:3" name="Btn" /></frame>`);
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.byId.get("1:1").name, "A & B");
  assert.equal(tree.byId.get("1:2").hidden, true);
  assert.equal(tree.byId.get("1:3").parent.id, "1:1");
});

test("reads rendered text from design context, including wrapper divs and instance children", () => {
  const texts = designContextTexts(DESIGN);
  assert.equal(texts.get("1:15").text, "First Name *");
  assert.equal(texts.get("1:15").fontSize, 14);
  assert.equal(texts.get("1:13").weight, "SemiBold");
  assert.equal(texts.get("I1:24;5:6").text, "Save & Close");
  assert.equal(texts.has("1:1"), false);
});

test("builds sections, required markers, chrome, instance text, and hidden layers", () => {
  const inv = buildInventory({ tree: parseMetadataXml(METADATA), nodeId: "1:1", dcTexts: designContextTexts(DESIGN) });
  assert.deepEqual(inv.chrome.map((c) => c.name).sort(), ["Frame 12", "Header"]);
  const titles = inv.sections.filter((s) => s.headingId).map((s) => [s.title, s.node]);
  assert.deepEqual(titles, [["Customer Info", "1:11"], ["Contact Details", "1:20"]]);
  const firstName = inv.texts.find((t) => t.id === "1:15");
  assert.equal(firstName.label, "First Name");
  assert.equal(firstName.required, true);
  assert.equal(firstName.layer, "Label");
  const save = inv.texts.find((t) => t.id === "I1:24;5:6");
  assert.equal(save.node, "1:24");
  assert.equal(save.section, "Contact Details");
  assert.equal(inv.texts.find((t) => t.id === "1:31").hidden, true);
  assert.deepEqual(inv.hidden.map((h) => h.texts), [["Assign Staff"]]);
  assert.equal(inv.textSource, "design-context");
});

test("matches requirement labels exactly, by alias, near (typo or shortened), or not at all", () => {
  const inv = buildInventory({ tree: parseMetadataXml(METADATA), nodeId: "1:1", dcTexts: designContextTexts(DESIGN) });
  const result = matchRequirements(
    [
      { id: "F1", label: "First Name", section: "Customer Info" },
      { id: "F2", label: "Customer Type" },
      { id: "F3", label: "Add Row", section: "Contact Details" },
      { id: "F4", label: "Save & Close (button)" },
      { id: "F5", label: "Upload" },
    ],
    inv,
  );
  assert.deepEqual(
    result.map((r) => [r.id, r.kind, r.text ?? null, r.required]),
    [
      ["F1", "exact", "First Name *", true],
      ["F2", "near", "Custmer Type", false],
      ["F3", "near", "Add", false],
      ["F4", "alias", "Save & Close", false],
      ["F5", "none", null, false],
    ],
  );
  assert.ok(similarity("SSC/SCS", "SSC/CSC") >= 0.6);
  assert.ok(similarity("Upload", "Contact Details") < 0.6);
});

/** A Streamable HTTP MCP server: SSE or JSON replies, session header, desktop-style tool schemas (no fileKey). */
function mockFigmaServer({ sse = true, metadata = METADATA, design = DESIGN } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method === "DELETE") return res.writeHead(200).end();
      const msg = JSON.parse(body);
      if (msg.id == null) return res.writeHead(202).end();
      if (msg.method !== "initialize" && req.headers["mcp-session-id"] !== "s1") return res.writeHead(400).end();
      let result;
      if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", serverInfo: { name: "mock" }, capabilities: {} };
      if (msg.method === "tools/list") {
        result = {
          tools: ["get_metadata", "get_design_context", "get_screenshot", "get_variable_defs", "get_code_connect_map"].map((name) => ({
            name,
            inputSchema: { type: "object", properties: { nodeId: {}, ...(name === "get_design_context" ? { clientFrameworks: {}, forceCode: {} } : {}) } },
          })),
        };
      }
      if (msg.method === "tools/call") {
        const { name, arguments: args } = msg.params;
        calls.push({ name, args });
        if (args.nodeId !== "1:1") result = { isError: true, content: [{ type: "text", text: "node not found" }] };
        else if (name === "get_metadata") result = { content: [{ type: "text", text: metadata }] };
        else if (name === "get_design_context") result = { content: [{ type: "text", text: design }] };
        else if (name === "get_screenshot") result = { content: [{ type: "image", data: Buffer.from("png").toString("base64"), mimeType: "image/png" }] };
        else if (name === "get_variable_defs") result = { content: [{ type: "text", text: '{"color/primary":"#EB0A1E"}' }] };
        else result = { content: [{ type: "text", text: '{"1:24":{"codeConnectName":"ActionButtons","codeConnectSrc":"src/components/common/ActionButtons.tsx"}}' }] };
      }
      const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
      const headers = msg.method === "initialize" ? { "mcp-session-id": "s1" } : {};
      if (sse) res.writeHead(200, { ...headers, "content-type": "text/event-stream" }).end(`event: message\ndata: ${reply}\n\n`);
      else res.writeHead(200, { ...headers, "content-type": "application/json" }).end(reply);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}/mcp` })));
}

test("MCP client handles JSON and SSE replies, sessions, schema-filtered args, and tool errors", async () => {
  assert.deepEqual(parseSseMessages('event: message\ndata: {"id":1}\n\n: ping\n\n'), [{ id: 1 }]);
  for (const sse of [true, false]) {
    const { server, url } = await mockFigmaServer({ sse });
    try {
      const client = await connectMcp(url);
      assert.equal(client.findTool("get_code", "get_design_context"), "get_design_context");
      assert.deepEqual(client.argsFor("get_metadata", { nodeId: "1:1", fileKey: "KEY" }), { nodeId: "1:1" });
      const content = await client.callTool("get_metadata", { nodeId: "1:1" });
      assert.match(content[0].text, /Customer - Add/);
      await assert.rejects(client.callTool("get_metadata", { nodeId: "9:9" }), (err) => err instanceof McpError && /node not found/.test(err.message));
      await client.close();
    } finally {
      server.close();
    }
  }
});

function featureWithContract() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "figma-"));
  fs.mkdirSync(path.join(root, "raw"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "ui-contract.json"),
    JSON.stringify({
      screen: { name: "Add Customer", figma: { fileKey: "KEY", nodeId: "1:1", frames: [] } },
      uiStructure: { sections: [{ id: "SEC-1", title: "Customer Info" }, { id: "SEC-2", title: "Contact Details" }] },
      fields: [
        { id: "CMP-1", label: "First Name", section: "SEC-1" },
        { id: "CMP-2", label: "Upload", section: "SEC-1" },
      ],
    }),
  );
  return root;
}

test("snapshotFigma saves the capture, writes the inventory with contract matches, and falls back to the saved snapshot", async () => {
  const root = featureWithContract();
  const { server, url, calls } = await mockFigmaServer();
  const previousUrl = process.env.FIGMA_MCP_URL;
  process.env.FIGMA_MCP_URL = url;
  try {
    const result = await snapshotFigma({ root, key: "WCRM999999", workflowRoot: root });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.map((c) => c.name), ["get_metadata", "get_design_context", "get_screenshot", "get_variable_defs", "get_code_connect_map"]);
    assert.equal("fileKey" in calls[0].args, false);
    for (const file of ["1-1.metadata.xml", "1-1.design.tsx", "1-1.png", "1-1.variables.json", "1-1.code-connect.json", "inventory.md", "inventory.json"]) {
      assert.ok(fs.existsSync(path.join(root, "raw", "figma", file)), file);
    }
    const md = fs.readFileSync(path.join(root, "raw", "figma", "inventory.md"), "utf8");
    assert.match(md, /\| CMP-1 \| First Name \| First Name \* \| exact \| `1:14` \|/);
    assert.match(md, /\| CMP-2 \| Upload \| — \| none \|/);
    assert.match(md, /ActionButtons/);
    assert.match(md, /Figma text with no contract counterpart.*Custmer Type/);
    assert.doesNotMatch(md, /Somchai/);
  } finally {
    server.close();
  }

  // Server gone: reuse the saved snapshot instead of failing.
  process.env.FIGMA_MCP_URL = "http://127.0.0.1:9/mcp";
  try {
    const again = await snapshotFigma({ root, key: "WCRM999999", workflowRoot: root, connectTimeoutMs: 1500 });
    assert.equal(again.ok, true);
    assert.match(again.warnings.join(" "), /Using the saved snapshot/);
    assert.equal(again.screens[0].changed, false);
  } finally {
    if (previousUrl === undefined) delete process.env.FIGMA_MCP_URL;
    else process.env.FIGMA_MCP_URL = previousUrl;
  }
});

test("snapshotFigma reports a missing link and an unreachable server without a saved snapshot", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "figma-none-"));
  assert.equal((await snapshotFigma({ root: empty, key: "K", workflowRoot: empty })).reason, "no-link");
  const root = featureWithContract();
  const previousUrl = process.env.FIGMA_MCP_URL;
  process.env.FIGMA_MCP_URL = "http://127.0.0.1:9/mcp";
  try {
    const result = await snapshotFigma({ root, key: "K", workflowRoot: root, connectTimeoutMs: 1500 });
    assert.equal(result.reason, "unreachable");
    assert.match(result.warnings[0], /Dev Mode/);
  } finally {
    if (previousUrl === undefined) delete process.env.FIGMA_MCP_URL;
    else process.env.FIGMA_MCP_URL = previousUrl;
  }
});
