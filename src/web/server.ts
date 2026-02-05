
import express, { Request, Response } from 'express';
import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { Server } from 'socket.io';
import SocketIOClient from 'socket.io-client';
import logger from '../utils/logger';
import { toolRegistry } from '../tools';
import { makeGeminiCompatible, needsGeminiCompatibility } from '../utils/gemini-compatibility';
import { JsonRpcRequest, JsonRpcResponse } from '../types/mcp';

// Default port for Web Server
const DEFAULT_PORT = 3006;

// Lock file path
const LOCK_DIR = path.join(os.homedir(), '.gebrai');
const LOCK_FILE = path.join(LOCK_DIR, 'server.lock');

interface LockFileContent {
  pid: number;
  port: number;
  startTime: string;
}

/**
 * Check if a process is running by PID
 */
function isProcessRunning(pid: number): boolean {
  try {
    // Sending signal 0 doesn't kill the process, just checks if it exists
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Read lock file content
 */
function readLockFile(): LockFileContent | null {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const content = fs.readFileSync(LOCK_FILE, 'utf-8');
      return JSON.parse(content) as LockFileContent;
    }
  } catch (e) {
    logger.warn('Failed to read lock file:', e);
  }
  return null;
}

/**
 * Write lock file
 */
function writeLockFile(port: number): void {
  try {
    if (!fs.existsSync(LOCK_DIR)) {
      fs.mkdirSync(LOCK_DIR, { recursive: true });
    }
    const content: LockFileContent = {
      pid: process.pid,
      port,
      startTime: new Date().toISOString()
    };
    fs.writeFileSync(LOCK_FILE, JSON.stringify(content, null, 2));
    logger.debug(`Lock file created: ${LOCK_FILE}`);
  } catch (e) {
    logger.warn('Failed to write lock file:', e);
  }
}

/**
 * Delete lock file
 */
function deleteLockFile(): void {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      fs.unlinkSync(LOCK_FILE);
      logger.debug('Lock file deleted');
    }
  } catch (e) {
    logger.warn('Failed to delete lock file:', e);
  }
}

// SSE client connection type
interface SSEClient {
  id: string;
  res: Response;
  isInitialized: boolean;
}

export class WebServer {
  private app: express.Application;
  private server: http.Server;
  private io: Server;
  private port: number;
  private isStarted: boolean = false;
  private isPrimary: boolean = false;  // Whether this instance owns the Web Server
  private clientSocket: ReturnType<typeof SocketIOClient> | null = null;  // Socket.IO client for secondary instances
  private sseClients: Map<string, SSEClient> = new Map();  // SSE clients for MCP over HTTP
  private httpSessionInitialized: Map<string, boolean> = new Map();  // Track HTTP session initialization

  constructor(port: number = DEFAULT_PORT) {
    this.port = port;
    this.app = express();
    this.server = http.createServer(this.app);
    this.io = new Server(this.server);

    this.setupMiddleware();
    this.setupMcpRoutes();
    this.setupRoutes();
    this.setupSocketIO();
  }

  /**
   * Setup Express middleware
   */
  private setupMiddleware() {
    this.app.use(express.json());
    
    // CORS for development
    this.app.use((req, res, next) => {
      res.header('Access-Control-Allow-Origin', '*');
      res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.header('Access-Control-Allow-Headers', 'Content-Type, X-Session-Id');
      if (req.method === 'OPTIONS') {
        res.sendStatus(200);
        return;
      }
      next();
    });
  }

  /**
   * Setup MCP HTTP endpoints
   */
  private setupMcpRoutes() {
    // SSE endpoint for server-to-client communication
    this.app.get('/mcp/sse', (req: Request, res: Response) => {
      const sessionId = (req.query['sessionId'] as string) || this.generateSessionId();
      
      logger.info(`SSE client connected: ${sessionId}`);
      
      // Set SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Session-Id', sessionId);
      res.flushHeaders();

      // Send initial connection event
      this.sendSSEEvent(res, 'connected', { sessionId });

      // Store client
      this.sseClients.set(sessionId, {
        id: sessionId,
        res,
        isInitialized: false
      });

      // Handle client disconnect
      req.on('close', () => {
        logger.info(`SSE client disconnected: ${sessionId}`);
        this.sseClients.delete(sessionId);
        this.httpSessionInitialized.delete(sessionId);
      });

      // Keep-alive ping every 30 seconds
      const keepAliveInterval = setInterval(() => {
        if (this.sseClients.has(sessionId)) {
          this.sendSSEEvent(res, 'ping', { timestamp: Date.now() });
        } else {
          clearInterval(keepAliveInterval);
        }
      }, 30000);
    });

    // MCP message endpoint (handles all JSON-RPC requests)
    this.app.post('/mcp/message', async (req: Request, res: Response) => {
      const sessionId = (req.headers['x-session-id'] as string) || 'default';
      
      try {
        const request = req.body as JsonRpcRequest;
        logger.debug(`MCP HTTP request: ${request.method}`, { sessionId, id: request.id });

        const response = await this.processHttpMcpRequest(request, sessionId);
        
        if (response !== null) {
          res.json(response);
          
          // Also send via SSE if client is connected
          const sseClient = this.sseClients.get(sessionId);
          if (sseClient) {
            this.sendSSEEvent(sseClient.res, 'response', response);
          }
        } else {
          // For notifications, just acknowledge
          res.status(204).send();
        }
      } catch (error) {
        logger.error('Error processing MCP HTTP request:', error);
        const errorResponse: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : 'Internal error'
          }
        };
        res.status(500).json(errorResponse);
      }
    });

    // Convenience endpoints for common operations
    this.app.get('/mcp/tools', async (_req: Request, res: Response) => {
      try {
        const rawTools = toolRegistry.getTools();
        const tools = rawTools.map(tool => {
          if (needsGeminiCompatibility(tool.inputSchema)) {
            return {
              ...tool,
              inputSchema: makeGeminiCompatible(tool.inputSchema)
            };
          }
          return tool;
        });
        res.json({ tools });
      } catch (error) {
        logger.error('Error listing tools:', error);
        res.status(500).json({ error: 'Failed to list tools' });
      }
    });

    this.app.post('/mcp/tools/:name', async (req: Request, res: Response) => {
      const toolName = req.params['name'] as string;
      const args = req.body || {};

      try {
        const result = await toolRegistry.executeTool(toolName, args);
        res.json({ result });
      } catch (error) {
        logger.error(`Error executing tool ${toolName}:`, error);
        res.status(500).json({ 
          error: error instanceof Error ? error.message : 'Tool execution failed' 
        });
      }
    });

    // Server info endpoint
    this.app.get('/mcp/info', (_req: Request, res: Response) => {
      res.json({
        name: 'GeoGebra MCP Tool',
        version: '1.1.0',
        description: 'Model Context Protocol server for GeoGebra mathematical visualization',
        protocolVersion: '2024-11-05',
        toolCount: toolRegistry.getToolCount(),
        capabilities: {
          tools: { listChanged: false },
          httpTransport: true,
          sseSupport: true
        }
      });
    });

    // ============= GeoGebra Sync API Endpoints =============

    // GET /api/geogebra/state - Get current backend GeoGebra state
    this.app.get('/api/geogebra/state', async (_req: Request, res: Response) => {
      try {
        const state = await this.getBackendState();
        res.json(state);
      } catch (error) {
        logger.error('API get state error:', error);
        res.status(500).json({ 
          success: false, 
          error: error instanceof Error ? error.message : 'Failed to get state' 
        });
      }
    });

    // POST /api/geogebra/clear - Clear backend GeoGebra construction
    this.app.post('/api/geogebra/clear', async (_req: Request, res: Response) => {
      try {
        await this.clearBackend();
        // Broadcast clear to all connected clients
        this.io.emit('clear_all');
        res.json({ success: true, message: 'Construction cleared' });
      } catch (error) {
        logger.error('API clear error:', error);
        res.status(500).json({ 
          success: false, 
          error: error instanceof Error ? error.message : 'Failed to clear' 
        });
      }
    });

    // POST /api/geogebra/command - Execute command on backend
    this.app.post('/api/geogebra/command', async (req: Request, res: Response) => {
      const { command } = req.body;
      
      if (!command || typeof command !== 'string') {
        res.status(400).json({ success: false, error: 'Missing command parameter' });
        return;
      }

      try {
        await this.executeOnBackend(command);
        // Broadcast to all connected clients
        this.io.emit('command', command);
        res.json({ success: true, command });
      } catch (error) {
        logger.error('API command error:', error);
        res.status(500).json({ 
          success: false, 
          error: error instanceof Error ? error.message : 'Failed to execute command' 
        });
      }
    });
  }

  /**
   * Process MCP request received via HTTP
   */
  private async processHttpMcpRequest(request: JsonRpcRequest, sessionId: string): Promise<JsonRpcResponse | null> {
    switch (request.method) {
      case 'initialize':
        this.httpSessionInitialized.set(sessionId, true);
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: { listChanged: false }
            },
            serverInfo: {
              name: 'GeoGebra MCP Tool',
              version: '1.1.0'
            }
          }
        };

      case 'notifications/initialized':
        // Update SSE client status
        const client = this.sseClients.get(sessionId);
        if (client) {
          client.isInitialized = true;
        }
        return null;

      case 'tools/list':
        if (!this.httpSessionInitialized.get(sessionId)) {
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32600,
              message: 'Server not initialized'
            }
          };
        }
        
        const rawTools = toolRegistry.getTools();
        const tools = rawTools.map(tool => {
          if (needsGeminiCompatibility(tool.inputSchema)) {
            return {
              ...tool,
              inputSchema: makeGeminiCompatible(tool.inputSchema)
            };
          }
          return tool;
        });
        
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: { tools }
        };

      case 'tools/call':
        if (!this.httpSessionInitialized.get(sessionId)) {
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32600,
              message: 'Server not initialized'
            }
          };
        }

        const params = request.params as { name: string; arguments?: Record<string, unknown> };
        if (!params || typeof params.name !== 'string') {
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32602,
              message: 'Missing or invalid tool name'
            }
          };
        }

        try {
          const result = await toolRegistry.executeTool(params.name, params.arguments || {});
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            result
          };
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32001,
              message: error instanceof Error ? error.message : 'Tool execution failed'
            }
          };
        }

      default:
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          error: {
            code: -32601,
            message: `Method not found: ${request.method}`
          }
        };
    }
  }

  /**
   * Send SSE event to client
   */
  private sendSSEEvent(res: Response, event: string, data: unknown) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  /**
   * Generate unique session ID
   */
  private generateSessionId(): string {
    return `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Broadcast MCP event to all SSE clients
   */
  public broadcastMcpEvent(event: string, data: unknown) {
    this.sseClients.forEach((client) => {
      if (client.isInitialized) {
        this.sendSSEEvent(client.res, event, data);
      }
    });
  }

  private setupRoutes() {
    // Serve static files from public directory
    this.app.use(express.static(path.join(__dirname, 'public')));

    // Default route
    this.app.get('/', (_req, res) => {
      res.sendFile(path.join(__dirname, 'public', 'index.html'));
    });
  }

  private setupSocketIO() {
    this.io.on('connection', (socket) => {
      logger.info('Web client connected');

      // Listen for broadcast requests from secondary instances
      socket.on('broadcast_command', (command: string) => {
        logger.debug(`Received broadcast request: ${command}`);
        this.io.emit('command', command);
      });

      // Sync from backend: get current GeoGebra state and send to client
      socket.on('sync_from_backend', async () => {
        logger.info('Client requested sync from backend');
        try {
          const state = await this.getBackendState();
          socket.emit('sync_state', state);
          logger.info(`Sent ${state.objects?.length || 0} objects to client`);
        } catch (error) {
          logger.error('Failed to get backend state:', error);
          socket.emit('sync_error', { 
            message: error instanceof Error ? error.message : 'Failed to get backend state' 
          });
        }
      });

      // Clear backend: clear GeoGebra construction and notify all clients
      socket.on('clear_backend', async () => {
        logger.info('Client requested clear backend');
        try {
          await this.clearBackend();
          // Broadcast clear event to all clients
          this.io.emit('clear_all');
          logger.info('Backend cleared and broadcast to all clients');
        } catch (error) {
          logger.error('Failed to clear backend:', error);
          socket.emit('sync_error', { 
            message: error instanceof Error ? error.message : 'Failed to clear backend' 
          });
        }
      });

      // Push command: execute command on backend and broadcast to other clients
      socket.on('push_command', async (command: string) => {
        logger.info(`Client pushing command to backend: ${command}`);
        try {
          await this.executeOnBackend(command);
          // Broadcast to other clients (excluding sender)
          socket.broadcast.emit('command', command);
          // Confirm to sender
          socket.emit('command_executed', { command, success: true });
          logger.info(`Command executed and broadcast: ${command}`);
        } catch (error) {
          logger.error(`Failed to execute command: ${command}`, error);
          socket.emit('sync_error', { 
            message: error instanceof Error ? error.message : 'Failed to execute command',
            command 
          });
        }
      });

      socket.on('disconnect', () => {
        logger.info('Web client disconnected');
      });
    });
  }

  public broadcastCommand(command: string) {
    if (this.isPrimary && this.isStarted) {
      // Primary instance: broadcast directly
      this.io.emit('command', command);
    } else if (this.clientSocket && this.clientSocket.connected) {
      // Secondary instance: send to primary via Socket.IO client
      this.clientSocket.emit('broadcast_command', command);
    } else {
      logger.warn('Cannot broadcast command: not connected to Web Server');
    }
  }

  /**
   * Get current GeoGebra backend state (all objects)
   */
  private async getBackendState(): Promise<{ success: boolean; objects: unknown[]; objectCount: number }> {
    try {
      const result = await toolRegistry.executeTool('geogebra_get_objects', { type: 'all' });
      
      // Parse the result from tool execution
      if (result.content && result.content[0] && result.content[0].text) {
        const parsed = JSON.parse(result.content[0].text);
        return {
          success: parsed.success,
          objects: parsed.objects || [],
          objectCount: parsed.objectCount || 0
        };
      }
      
      return { success: false, objects: [], objectCount: 0 };
    } catch (error) {
      logger.error('getBackendState error:', error);
      throw error;
    }
  }

  /**
   * Clear the GeoGebra backend construction
   */
  private async clearBackend(): Promise<void> {
    try {
      await toolRegistry.executeTool('geogebra_clear_construction', {});
      logger.info('Backend GeoGebra construction cleared');
    } catch (error) {
      logger.error('clearBackend error:', error);
      throw error;
    }
  }

  /**
   * Execute a GeoGebra command on the backend
   */
  private async executeOnBackend(command: string): Promise<void> {
    try {
      await toolRegistry.executeTool('geogebra_eval_command', { command });
      logger.debug(`Backend command executed: ${command}`);
    } catch (error) {
      logger.error('executeOnBackend error:', error);
      throw error;
    }
  }

  /**
   * Check if a port is available
   */
  private async isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const testServer = net.createServer();
      
      testServer.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          resolve(false);
        } else {
          resolve(false);
        }
      });

      testServer.once('listening', () => {
        testServer.close(() => {
          resolve(true);
        });
      });

      testServer.listen(port);
    });
  }

  /**
   * Connect to an existing Web Server as a client
   */
  private async connectToExisting(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const url = `http://localhost:${port}`;
      logger.info(`🔗 Connecting to existing Web Server at ${url}...`);
      
      this.clientSocket = SocketIOClient(url, {
        timeout: 5000,
        reconnection: true,
        reconnectionAttempts: 3
      });

      const connectTimeout = setTimeout(() => {
        logger.warn('Connection timeout, existing server may be stale');
        this.clientSocket?.disconnect();
        this.clientSocket = null;
        resolve(false);
      }, 5000);

      this.clientSocket.on('connect', () => {
        clearTimeout(connectTimeout);
        logger.info(`✅ Connected to existing Web Server at ${url}`);
        this.isStarted = true;
        this.isPrimary = false;
        this.port = port;
        resolve(true);
      });

      this.clientSocket.on('connect_error', (err: Error) => {
        clearTimeout(connectTimeout);
        logger.warn(`Failed to connect to existing server: ${err.message}`);
        this.clientSocket?.disconnect();
        this.clientSocket = null;
        resolve(false);
      });
    });
  }

  /**
   * Start the web server with lock file coordination
   */
  public async start(): Promise<void> {
    // Check for existing lock file
    const lockInfo = readLockFile();
    
    if (lockInfo) {
      logger.debug(`Found lock file: PID=${lockInfo.pid}, Port=${lockInfo.port}`);
      
      // Check if the process is still running
      if (isProcessRunning(lockInfo.pid)) {
        logger.info(`📋 Existing Web Server found (PID: ${lockInfo.pid}, Port: ${lockInfo.port})`);
        
        // Try to connect to the existing server
        const connected = await this.connectToExisting(lockInfo.port);
        
        if (connected) {
          logger.info('🔄 Reusing existing Web Server instance');
          return;
        } else {
          logger.warn('Existing server not responding, will start new instance');
          deleteLockFile();
        }
      } else {
        logger.info('🧹 Stale lock file found (process not running), cleaning up');
        deleteLockFile();
      }
    }

    // No existing server, start as primary
    await this.startAsPrimary();
  }

  /**
   * Start as the primary Web Server instance
   */
  private async startAsPrimary(): Promise<void> {
    // Check if port is available
    const isAvailable = await this.isPortAvailable(this.port);
    
    if (!isAvailable) {
      logger.error(`❌ Port ${this.port} is already in use but no valid lock file found!`);
      logger.error(`This may be a stale process. Please clean up manually:`);
      logger.error(`  lsof -ti :${this.port} | xargs kill -9`);
      process.exit(1);
    }

    // Port is available, start the server
    return new Promise((resolve) => {
      this.server.once('error', (error: NodeJS.ErrnoException) => {
        logger.error('Web server error:', error);
        process.exit(1);
      });

      this.server.listen(this.port, () => {
        this.isStarted = true;
        this.isPrimary = true;
        
        // Write lock file
        writeLockFile(this.port);
        
        // Clean up lock file on process exit
        process.on('exit', () => {
          if (this.isPrimary) {
            deleteLockFile();
          }
        });
        
        process.on('SIGINT', () => {
          if (this.isPrimary) {
            deleteLockFile();
          }
        });
        
        process.on('SIGTERM', () => {
          if (this.isPrimary) {
            deleteLockFile();
          }
        });
        
        logger.info(`✅ Web server running at http://localhost:${this.port} (Primary)`);
        resolve();
      });
    });
  }

  /**
   * Stop the web server
   */
  public async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.clientSocket) {
        this.clientSocket.disconnect();
        this.clientSocket = null;
      }
      
      if (this.isPrimary && this.isStarted) {
        deleteLockFile();
        this.server.close(() => {
          this.isStarted = false;
          logger.info('Web server stopped');
          resolve();
        });
      } else {
        this.isStarted = false;
        resolve();
      }
    });
  }

  /**
   * Get the port the server is running on
   */
  public getPort(): number {
    return this.port;
  }

  /**
   * Check if server is started (or connected to existing)
   */
  public isServerStarted(): boolean {
    return this.isStarted;
  }

  /**
   * Check if this instance is the primary (owns the Web Server)
   */
  public isPrimaryInstance(): boolean {
    return this.isPrimary;
  }
}
