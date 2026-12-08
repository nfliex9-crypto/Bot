"""Read-only MT5 MCP smoke test; run on the machine hosting MT5.

Set MT5_MCP_TOKEN in the environment. Never expose the local MCP port.
No production imports, orders, EA changes or database writes.
"""
import argparse
import json
import os

import httpx

URL = "http://127.0.0.1:22346/mcp"
READ_ONLY = frozenset({
    "get_marketwatch_symbols", "get_chart_history",
    "get_chart_ticks_history", "get_trading_account_info",
    "get_trading_open_positions", "get_trading_history_orders",
    "get_trading_history_positions", "get_time_information",
    "economic_calendar_list_values", "tester_get_status",
    "tester_get_report",
})


class MT5MCP:
    def __init__(self, client):
        self.client = client
        self.request_id = 0

    def rpc(self, method, params=None, notification=False):
        body = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        if not notification:
            self.request_id += 1
            body["id"] = self.request_id
        with self.client.stream("POST", URL, json=body) as response:
            response.raise_for_status()
            session = response.headers.get("Mcp-Session-Id")
            if session:
                self.client.headers["Mcp-Session-Id"] = session
            if notification:
                return None
            if "text/event-stream" in response.headers.get("content-type", ""):
                parts = []
                for line in response.iter_lines():
                    if line.startswith("data:"):
                        parts.append(line[5:].lstrip())
                    elif not line and parts:
                        message = json.loads("\n".join(parts))
                        parts = []
                        if isinstance(message, dict) and message.get("id") == body["id"]:
                            break
                else:
                    raise RuntimeError("No matching MCP response")
            else:
                response.read()
                message = response.json()
            if message.get("id") != body["id"] or "error" in message:
                raise RuntimeError("MCP request rejected or response mismatch")
            return message["result"]

    def initialize(self):
        result = self.rpc("initialize", {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "sentinel-mt5-readonly", "version": "0.1"},
        })
        version = result["protocolVersion"]
        if version not in {"2025-03-26", "2025-06-18", "2025-11-25"}:
            raise RuntimeError("Unsupported MCP protocol version")
        self.client.headers["MCP-Protocol-Version"] = version
        self.rpc("notifications/initialized", notification=True)
        return result

    def tools(self):
        cursor = None
        seen = set()
        found = {}
        while True:
            result = self.rpc("tools/list", {"cursor": cursor} if cursor else {})
            found.update({tool["name"]: tool for tool in result["tools"]})
            cursor = result.get("nextCursor")
            if not cursor:
                return found
            if cursor in seen:
                raise RuntimeError("Repeated MCP pagination cursor")
            seen.add(cursor)

    def call(self, name, arguments=None):
        if name not in READ_ONLY:
            raise PermissionError("Tool not permitted in read-only mode")
        if name not in self.tools():
            raise RuntimeError("Requested tool is not exposed by this terminal")
        result = self.rpc("tools/call", {"name": name, "arguments": arguments or {}})
        if result.get("isError"):
            raise RuntimeError("MCP tool reported an error")
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tool", choices=sorted(READ_ONLY))
    parser.add_argument("--args", default="{}", help="JSON tool arguments")
    args = parser.parse_args()
    token = os.environ.get("MT5_MCP_TOKEN", "").strip()
    if not token:
        parser.error("Set MT5_MCP_TOKEN locally; do not commit it.")
    arguments = json.loads(args.args)
    if not isinstance(arguments, dict):
        parser.error("--args must be a JSON object")
    with httpx.Client(
        headers={"Authorization": "Bearer " + token,
                 "Accept": "application/json, text/event-stream"},
        timeout=30.0, trust_env=False, follow_redirects=False,
    ) as client:
        mt5 = MT5MCP(client)
        info = mt5.initialize()
        tools = mt5.tools()
        if args.tool:
            # Results may contain private broker/account information.
            print(json.dumps(mt5.call(args.tool, arguments), indent=2))
        else:
            print(json.dumps({
                "server": info.get("serverInfo"),
                "protocol": info["protocolVersion"],
                "read_only_tools": sorted(READ_ONLY.intersection(tools)),
                "missing": sorted(READ_ONLY.difference(tools)),
            }, indent=2))


if __name__ == "__main__":
    main()
