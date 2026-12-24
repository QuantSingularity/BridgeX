import hashlib
import hmac
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from bridgex_sdk import BridgeXAuthError, BridgeXClient, WebhooksClient


class Stub(BaseHTTPRequestHandler):
    status, body = 200, b"{}"
    seen = []

    def _handle(self):
        length = int(self.headers.get("Content-Length") or 0)
        Stub.seen.append((self.command, self.path, self.rfile.read(length)))
        self.send_response(Stub.status)
        self.end_headers()
        self.wfile.write(Stub.body)

    do_GET = do_POST = do_DELETE = _handle

    def log_message(self, *args):
        pass


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.client = BridgeXClient("id", "secret", base_url=url)

    @classmethod
    def tearDownClass(cls):
        cls.client._session.close()
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Stub.status, Stub.body = 200, b"{}"

    def test_path_values_are_encoded(self):
        self.client.accounts.get("a/b")
        self.assertEqual(Stub.seen[-1][1], "/v1/accounts/a%2Fb")

    def test_link_sends_redirect_uri(self):
        self.client.link.create("chase", "https://app.test/done")
        body = json.loads(Stub.seen[-1][2])
        self.assertEqual(body["redirect_uri"], "https://app.test/done")

    def test_auth_errors_are_typed(self):
        Stub.status = 401
        with self.assertRaises(BridgeXAuthError):
            self.client.accounts.list()

    def test_webhook_signature(self):
        signature = "sha256=" + hmac.new(b"k", b"body", hashlib.sha256).hexdigest()
        self.assertTrue(WebhooksClient.verify_signature("k", b"body", signature))
        self.assertFalse(WebhooksClient.verify_signature("k", b"x", signature))


if __name__ == "__main__":
    unittest.main()
