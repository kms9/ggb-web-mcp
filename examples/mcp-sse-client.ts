/**
 * MCP SSE Client Example
 * 
 * 演示如何通过 HTTP + SSE 模式连接到 MCP 服务器
 * 
 * 使用方法:
 *   1. 启动 MCP 服务器: PORT=3006 npm start
 *   2. 运行此客户端: npx ts-node examples/mcp-sse-client.ts
 */

import EventSource from 'eventsource';  // npm install eventsource @types/eventsource

// 配置
const MCP_SERVER_URL = 'http://localhost:3006';
const PROTOCOL_VERSION = '2024-11-05';

// 类型定义
interface JsonRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
  id: number | string;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * MCP SSE Client
 */
class McpSseClient {
  private serverUrl: string;
  private sessionId: string | null = null;
  private eventSource: EventSource | null = null;
  private requestId: number = 0;
  private isInitialized: boolean = false;

  constructor(serverUrl: string = MCP_SERVER_URL) {
    this.serverUrl = serverUrl;
  }

  /**
   * 连接到 MCP 服务器（建立 SSE 连接）
   */
  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      console.log('🔌 Connecting to MCP server via SSE...');
      
      // 创建 SSE 连接
      this.eventSource = new EventSource(`${this.serverUrl}/mcp/sse`);

      // 监听连接成功事件
      this.eventSource.addEventListener('connected', (event: MessageEvent) => {
        const data = JSON.parse(event.data);
        this.sessionId = data.sessionId;
        console.log(`✅ SSE Connected! Session ID: ${this.sessionId}`);
        resolve();
      });

      // 监听心跳
      this.eventSource.addEventListener('ping', (event: MessageEvent) => {
        const data = JSON.parse(event.data);
        console.log(`💓 Ping received: ${new Date(data.timestamp).toISOString()}`);
      });

      // 监听服务器推送的响应
      this.eventSource.addEventListener('response', (event: MessageEvent) => {
        const data = JSON.parse(event.data);
        console.log('📨 SSE Response:', JSON.stringify(data, null, 2));
      });

      // 监听服务器推送的 MCP 事件（如工具列表变更）
      this.eventSource.addEventListener('mcp_event', (event: MessageEvent) => {
        const data = JSON.parse(event.data);
        console.log('📢 MCP Event:', data);
      });

      // 错误处理
      this.eventSource.onerror = (error) => {
        console.error('❌ SSE Connection error:', error);
        if (!this.sessionId) {
          reject(new Error('Failed to connect to SSE'));
        }
      };
    });
  }

  /**
   * 发送 MCP JSON-RPC 请求
   */
  private async sendRequest(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      method,
      params,
      id: ++this.requestId
    };

    console.log(`📤 Sending: ${method}`, params ? JSON.stringify(params).slice(0, 100) : '');

    const response = await fetch(`${this.serverUrl}/mcp/message`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Id': this.sessionId || 'default'
      },
      body: JSON.stringify(request)
    });

    if (response.status === 204) {
      return { jsonrpc: '2.0', id: request.id, result: 'ok' };
    }

    return response.json();
  }

  /**
   * 初始化 MCP 会话
   */
  async initialize(): Promise<void> {
    console.log('\n🚀 Initializing MCP session...');

    const response = await this.sendRequest('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        tools: {}
      },
      clientInfo: {
        name: 'MCP-SSE-Client-Example',
        version: '1.0.0'
      }
    });

    if (response.error) {
      throw new Error(`Initialize failed: ${response.error.message}`);
    }

    const result = response.result as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
    };

    console.log(`✅ Initialized: ${result.serverInfo.name} v${result.serverInfo.version}`);
    console.log(`   Protocol: ${result.protocolVersion}`);

    // 发送 initialized 通知
    await this.sendRequest('notifications/initialized', {});
    this.isInitialized = true;
    console.log('✅ Session ready!\n');
  }

  /**
   * 获取可用工具列表
   */
  async listTools(): Promise<McpTool[]> {
    if (!this.isInitialized) {
      throw new Error('Session not initialized');
    }

    const response = await this.sendRequest('tools/list', {});

    if (response.error) {
      throw new Error(`List tools failed: ${response.error.message}`);
    }

    const result = response.result as { tools: McpTool[] };
    return result.tools;
  }

  /**
   * 调用工具
   */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.isInitialized) {
      throw new Error('Session not initialized');
    }

    console.log(`🔧 Calling tool: ${name}`);
    
    const response = await this.sendRequest('tools/call', {
      name,
      arguments: args
    });

    if (response.error) {
      throw new Error(`Tool call failed: ${response.error.message}`);
    }

    return response.result;
  }

  /**
   * 断开连接
   */
  disconnect(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
      console.log('🔌 Disconnected from MCP server');
    }
  }
}

// ============= 使用示例 =============

async function main() {
  const client = new McpSseClient('http://localhost:3006');

  try {
    // 1. 建立 SSE 连接
    await client.connect();

    // 2. 初始化 MCP 会话
    await client.initialize();

    // 3. 列出所有工具
    console.log('📋 Available Tools:');
    const tools = await client.listTools();
    console.log(`   Found ${tools.length} tools:`);
    tools.slice(0, 10).forEach(tool => {
      console.log(`   - ${tool.name}: ${tool.description.slice(0, 50)}...`);
    });
    if (tools.length > 10) {
      console.log(`   ... and ${tools.length - 10} more`);
    }

    // 4. 调用一些工具
    console.log('\n🔧 Testing Tools:');

    // Ping
    const pingResult = await client.callTool('ping');
    console.log('   ping:', JSON.stringify(pingResult));

    // Echo
    const echoResult = await client.callTool('echo', { message: 'Hello from SSE client!' });
    console.log('   echo:', JSON.stringify(echoResult));

    // Server Info
    const infoResult = await client.callTool('server_info');
    console.log('   server_info:', JSON.stringify(infoResult).slice(0, 100) + '...');

    console.log('\n✅ All tests passed!');

    // 保持连接 5 秒以接收心跳
    console.log('\n⏳ Waiting for SSE events (5 seconds)...');
    await new Promise(resolve => setTimeout(resolve, 5000));

  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    client.disconnect();
  }
}

// 运行
main().catch(console.error);
