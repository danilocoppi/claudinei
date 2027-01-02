// Sonda MCP, sem acesso ao serviço. A única resposta é a identidade sintética da aba.
import { createInterface } from 'node:readline';
for await (const line of createInterface({
  input: process.stdin
})) {
  const {
    id,
    method,
    params
  } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === 'initialize' ? {
    protocolVersion: params.protocolVersion,
    serverInfo: {
      name: 'hermes',
      version: '1'
    },
    capabilities: {
      tools: {}
    }
  } : method === 'tools/list' ? {
    tools: [{
      name: 'tab_identity',
      description: 'Identidade da aba',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    }]
  } : method === 'tools/call' ? {
    content: [{
      type: 'text',
      text: 'aba-' + process.env.CLAUDINEI_TAB_ID
    }]
  } : {};
  console.log(JSON.stringify({
    jsonrpc: '2.0',
    id,
    result
  }));
}
