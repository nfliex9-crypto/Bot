import json
import unittest
import httpx
from mt5_mcp_probe import MT5MCP, URL


class ProbeTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.client = httpx.Client(transport=httpx.MockTransport(self.server))
        self.addCleanup(self.client.close)
        self.probe = MT5MCP(self.client)

    def server(self, request):
        self.assertEqual(str(request.url), URL)
        data = json.loads(request.content)
        self.calls.append(data)
        method = data['method']
        if method == 'initialize':
            return httpx.Response(200, headers={'Mcp-Session-Id': 'test-session'}, json={'jsonrpc': '2.0', 'id': data['id'], 'result': {'protocolVersion': '2025-03-26'}})
        if method == 'notifications/initialized':
            self.assertEqual(request.headers['Mcp-Session-Id'], 'test-session')
            self.assertEqual(request.headers['MCP-Protocol-Version'], '2025-03-26')
            return httpx.Response(202)
        if method == 'tools/list':
            result = {'tools': [{'name': 'get_trading_account_info'}, {'name': 'trade_send_market_order'}]}
        elif method == 'tools/call':
            self.assertEqual(data['params']['name'], 'get_trading_account_info')
            result = {'content': [{'type': 'text', 'text': 'mock account'}]}
        else:
            self.fail('unexpected method')
        return httpx.Response(200, json={'jsonrpc': '2.0', 'id': data['id'], 'result': result})

    def test_handshake(self):
        self.probe.initialize()
        self.assertEqual(len(self.calls), 2)

    def test_read_account(self):
        self.probe.initialize()
        self.assertEqual(self.probe.call('get_trading_account_info')['content'][0]['text'], 'mock account')

    def test_orders_blocked_before_network(self):
        for name in ('trade_send_market_order', 'trade_send_pending_order', 'trade_modify_sl_tp', 'trade_close_single_position', 'shell', 'tester_run_backtest'):
            with self.assertRaises(PermissionError):
                self.probe.call(name)
        self.assertEqual(self.calls, [])

    def test_unavailable_tool(self):
        with self.assertRaises(RuntimeError):
            self.probe.call('get_chart_history')
        self.assertEqual([c['method'] for c in self.calls], ['tools/list'])

    def test_sse_response(self):
        def handler(request):
            data = json.loads(request.content)
            message = json.dumps({'jsonrpc': '2.0', 'id': data['id'], 'result': {'tools': []}})
            return httpx.Response(200, headers={'content-type': 'text/event-stream'}, text='data: ' + message + '\n\n')
        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            self.assertEqual(MT5MCP(client).tools(), {})

    def test_error_response(self):
        def handler(request):
            data = json.loads(request.content)
            return httpx.Response(200, json={'jsonrpc': '2.0', 'id': data['id'], 'error': {'code': -32603}})
        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            with self.assertRaises(RuntimeError):
                MT5MCP(client).tools()


if __name__ == '__main__':
    unittest.main()
