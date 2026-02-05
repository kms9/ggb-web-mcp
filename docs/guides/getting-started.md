# 快速开始指南

本指南帮助你快速设置和使用 GGB Web MCP。

## 前置要求

- Node.js >= 18.0.0
- npm 或 yarn
- 支持 MCP 的 AI 客户端（如 Claude Desktop、Cursor）

## 安装步骤

### 1. 克隆项目

```bash
git clone git@github.com:kms9/ggb-web-mcp.git
cd ggb-web-mcp
```

### 2. 安装依赖

```bash
npm install
```

### 3. 构建项目

```bash
npm run build
```

### 4. 验证安装

```bash
node dist/cli.js --version
```

应该输出：`GGB Web MCP v1.0.0`

## 配置 AI 客户端

### Claude Desktop

1. 打开 Claude Desktop 配置文件：

   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`

2. 添加 MCP 服务器配置：

```json
{
  "mcpServers": {
    "geogebra": {
      "command": "node",
      "args": ["/absolute/path/to/ggb-web-mcp/dist/cli.js"]
    }
  }
}
```

3. 重启 Claude Desktop

### Cursor IDE

1. 打开 Cursor 设置（Cmd/Ctrl + ,）

2. 搜索 "MCP" 或 "Model Context Protocol"

3. 添加服务器配置：

```json
{
  "mcp": {
    "servers": {
      "geogebra": {
        "command": "node",
        "args": ["/absolute/path/to/ggb-web-mcp/dist/cli.js"]
      }
    }
  }
}
```

## 启动服务

### 标准模式

```bash
npm start
```

服务启动后会：
1. 启动 MCP 服务器（通过 stdin/stdout 通信）
2. 启动 Web 服务器在 http://localhost:3000

### 开发模式

```bash
npm run dev
```

支持热重载，适合开发调试。

### 指定端口

```bash
node dist/cli.js --port 3001
```

## 验证服务

### 检查 Web 服务器

打开浏览器访问 http://localhost:3000，应该看到 GeoGebra 可视化界面。

### 检查 API

```bash
# 获取服务器信息
curl http://localhost:3000/mcp/info

# 获取工具列表
curl http://localhost:3000/mcp/tools
```

## 第一次使用

### 通过 AI 客户端

在 Claude Desktop 或 Cursor 中尝试以下对话：

> 帮我创建一个三角形，顶点分别在 (0,0)、(4,0) 和 (2,3)

AI 会调用 `geogebra_create_polygon` 工具创建三角形，你可以在 http://localhost:3000 看到实时结果。

### 通过 HTTP API

```bash
# 创建一个点
curl -X POST http://localhost:3000/mcp/tools/geogebra_create_point \
  -H "Content-Type: application/json" \
  -d '{"name": "A", "x": 1, "y": 2}'

# 创建一个圆
curl -X POST http://localhost:3000/mcp/tools/geogebra_create_circle \
  -H "Content-Type: application/json" \
  -d '{"name": "c", "centerX": 0, "centerY": 0, "radius": 3}'
```

## 常用命令

| 命令 | 说明 |
|------|------|
| `npm start` | 启动生产服务器 |
| `npm run dev` | 开发模式（热重载）|
| `npm run build` | 构建项目 |
| `npm test` | 运行测试 |
| `npm run clean` | 清理构建产物 |

## 下一步

- 阅读 [API 参考](../api/README.md) 了解所有可用工具
- 查看 [示例代码](../../examples/) 学习更多用法
- 遇到问题？查看 [故障排除](../support/troubleshooting.md)

## 常见问题

### Q: Web 服务器端口被占用怎么办？

使用 `--port` 参数指定其他端口：

```bash
node dist/cli.js --port 3001
```

### Q: 如何查看详细日志？

使用 `--log-level debug`：

```bash
node dist/cli.js --log-level debug
```

### Q: 多个 MCP 实例如何共享 Web 服务器？

GGB Web MCP 使用锁文件机制自动协调多个实例。第一个启动的实例会成为主实例，后续实例自动连接到已有的 Web 服务器。
