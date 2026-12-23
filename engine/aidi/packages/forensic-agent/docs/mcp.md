# MCP

The engine can connect to MCP servers, but the `aidi` launcher always passes `--no-mcp`, so **agent sessions do not use them today**. You can still set up and test servers:

```text
aidi mcp add <server> -- <command> [args...]
aidi mcp add <server> --url <url>
aidi mcp list
aidi mcp login <server>
aidi mcp remove <server>
```

`aidi mcp --help` lists the options. `list` connects to the configured servers, so it starts their commands.

## Configuration

Servers are stored in `~/.aidi/agent/mcp.json`, or `.aidi/mcp.json` in a trusted project (`--local`):

```json
{
	"mcpServers": {
		"example": { "command": "example-server", "args": ["--stdio"], "exposure": "codemode" }
	}
}
```

`exposure` sets how the model reaches a server's tools:

| Value | Meaning |
|---|---|
| `codemode` | From [code mode](codemode.md) scripts (default) |
| `deferred` | After `tool_search` loads them |
| `direct` | Like a built-in tool |
| `hidden` | Not reachable |

`src/core/mcp-config-schema.ts` describes every field. When MCP is on, each call passes the [permission gate](forensic-policy.md) like any other tool.

## Sign-in

Servers that use OAuth need dynamic client registration or your own client ID (`--oauth-client-id`). Aïdi publishes no Client ID Metadata Document, so `clientRegistration: "cimd"` fails with an error that says so.
