#!/usr/bin/env python3
"""dsh fnOS 统一网关代理.

监听 Unix socket (${TRIM_APPDEST}/target/app.sock, 由 fnOS 统一网关转发),
把 HTTP/WebSocket 请求反向代理到 127.0.0.1:DSH_PORT (dsh web).

说明: dsh web 现经 cordis.patch.yml 覆盖 webserver 绑 0.0.0.0:DSH_PORT,
局域网/Tailscale 可直接访问 NAS_IP:DSH_PORT; 本代理是可选的第二条入口,
供经 fnOS 官方统一网关 /app/dsh → app.sock → 本代理 → 127.0.0.1:dsh 访问.

Host / Origin 处理: 优先透传浏览器真实 authority (与 Origin 一致),
不再无条件改写为 127.0.0.1:DSH_PORT。上游 dsh 0.4 的信任围栏
(isTrustedApiRequest) 要求 Host 在白名单内且 Origin.host === Host.host;
中间层 (统一网关 / FN Connect 隧道) 可能把 Host 改写成回环或 localhost,
若再把 Host 写死回环而 Origin 仍是外部域名, 会被围栏以 403 拒绝。
这里的策略: 用请求自带 Origin (http/https 且非 "null") 或 X-Forwarded-Host
还原浏览器真实 authority 作为后端 Host, 同时透传 Origin/Referer,
并保留 /app/dsh 前缀剥离与 HTML 垫片。非信任域名仍由后端 --trusted-host
信任围栏把关 (回环请求仍允许), 不放开未知 Host。
"""
import http.client
import json
import os
import re
import socket
import socketserver
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DSH_PORT = int(os.environ.get("DSH_PORT", "28000"))
SOCK_PATH = os.environ.get("SOCK_PATH", "/tmp/dsh_app.sock")
BACKEND = ("127.0.0.1", DSH_PORT)


def _log(msg: str):
    try:
        sys.stderr.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] proxy: {msg}\n")
        sys.stderr.flush()
    except Exception:
        pass

# WebSocket 帧编解码 (stdlib 手写, 反向代理用 - 透传)
def _ws_encode(data, opcode=0x1):
    header = bytearray([0x80 | opcode])
    length = len(data)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header += struct.pack(">H", length)
    else:
        header.append(127)
        header += struct.pack(">Q", length)
    return bytes(header) + data


def _ws_read_frame(sock):
    head = _recv_exact(sock, 2)
    if len(head) < 2:
        return None
    b1, b2 = head[0], head[1]
    opcode = b1 & 0x0F
    masked = b2 & 0x80
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack(">H", _recv_exact(sock, 2))[0]
    elif length == 127:
        length = struct.unpack(">Q", _recv_exact(sock, 8))[0]
    mask = _recv_exact(sock, 4) if masked else None
    payload = _recv_exact(sock, length)
    if mask and len(mask) == 4:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return (opcode, payload)


def _recv_exact(sock, n):
    data = b""
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            break
        data += chunk
    return data


def _relay(sock_a, sock_b):
    """双向透传原始字节流 (WebSocket 已升级后)."""
    def pump(src, dst):
        try:
            while True:
                data = src.recv(65536)
                if not data:
                    break
                dst.sendall(data)
        except Exception:
            pass
        finally:
            try:
                dst.shutdown(socket.SHUT_WR)
            except Exception:
                pass
    t1 = threading.Thread(target=pump, args=(sock_a, sock_b), daemon=True)
    t2 = threading.Thread(target=pump, args=(sock_b, sock_a), daemon=True)
    t1.start(); t2.start()
    t1.join(); t2.join()


# 统一网关前缀 (fnOS 以 /app/dsh 暴露, 需重写 HTML 里的绝对资源路径, 否则浏览器请求 /assets 丢前缀 404 → 空白页)
GATEWAY_PREFIX = os.environ.get("GATEWAY_PREFIX", "/app/dsh").rstrip("/") or "/app/dsh"


def _load_extra_shim_prefixes():
    """读取用户扩展的绝对路径前缀 (环境变量或 DATA_DIR/gateway_prefixes.conf)."""
    items = []
    env_raw = os.environ.get("GATEWAY_EXTRA_PREFIXES", "")
    if env_raw:
        items.extend(re.split(r"[\s,]+", env_raw.strip()))
    data_dir = os.environ.get("DATA_DIR", "")
    conf_path = os.path.join(data_dir, "gateway_prefixes.conf") if data_dir else ""
    if conf_path and os.path.isfile(conf_path):
        try:
            with open(conf_path, "r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    items.append(line)
        except Exception as e:
            _log(f"WARN read {conf_path} failed: {e}")
    out = []
    for raw in items:
        p = raw.strip()
        if not p or not p.startswith("/") or p.startswith("//"):
            continue
        if p != "/" and p not in out:
            out.append(p)
    return out


# 重写 HTML body: 把绝对资源路径 (/assets, /plugins, /manifest, /favicon) 加上统一网关前缀
# 否则经 fnOS 统一网关 /app/dsh 访问时, 浏览器按绝对路径请求 /assets/... 丢失前缀 → 404 空白页
def _origin_authority(origin: str) -> str:
    """提取合法 http(s) Origin 的 authority (host 或 host:port); 非法/null 返回空串."""
    if not origin or origin.strip().lower() == "null":
        return ""
    m = re.match(r"^(https?)://([^/]+)$", origin.strip(), re.I)
    if not m:
        return ""
    authority = m.group(2)
    # 基本合法性: 不含空白/@/控制字符, 防 CRLF 注入
    if not authority or any(c.isspace() or ord(c) < 32 for c in authority) or "@" in authority:
        return ""
    if ":" in authority:
        # 允许 IPv6 [..] 或普通 host:port, 校验端口部分为数字 (若有冒号后缀)
        host_part, _, port_part = authority.rpartition(":")
        if host_part and (not port_part.isdigit() or not (0 < int(port_part) < 65536)):
            return ""
    return authority


def _backend_authority(headers, origin: str = None) -> str:
    """计算转发给 dsh 后端的 Host authority, 使后端看到与浏览器一致的 Host/Origin.

    优先级:
      1. Origin 的 authority (浏览器 WebSocket/同源 POST 必带真实 Origin; 不受中间层改写 Host 影响)
      2. X-Forwarded-Host 首个值 (标准反代链路保留的原始 Host)
      3. 原始 Host 请求头
      4. 兜底回环 (仅当上游完全没给 Host 时)
    信任边界仍由 dsh 的 trustedHosts 检查 Host 把关: 未知域名照样 403,
    不会因为我们透传 Host 就放行不在白名单内的域名。
    """
    if origin is None:
        origin = headers.get("Origin") or headers.get("origin") or ""
    oa = _origin_authority(origin)
    if oa:
        return oa
    xfh = (headers.get("X-Forwarded-Host") or headers.get("x-forwarded-host") or "").split(",")[0].strip()
    if xfh and not any(c.isspace() or ord(c) < 32 for c in xfh) and "@" not in xfh:
        return xfh
    host = (headers.get("Host") or headers.get("host") or "").strip()
    if host and not any(c.isspace() or ord(c) < 32 for c in host) and "@" not in host:
        return host
    return f"127.0.0.1:{DSH_PORT}"


def _rebase_origin(url: str, loopback: str) -> str:
    """保留兼容: 仅用于显式需要回环对齐的旧调用 (不再由主链路无条件调用)."""
    m = re.match(r"^(https?://[^/]+)(/.*)?$", url, re.I)
    if not m:
        return url
    return loopback + (m.group(2) or "")


def _rewrite_html(data: bytes) -> bytes:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return data
    text = text.replace(
        'src="/assets/', f'src="{GATEWAY_PREFIX}/assets/'
    ).replace(
        'href="/assets/', f'href="{GATEWAY_PREFIX}/assets/'
    ).replace(
        'href="/plugins/', f'href="{GATEWAY_PREFIX}/plugins/'
    ).replace(
        'src="/plugins/', f'src="{GATEWAY_PREFIX}/plugins/'
    ).replace(
        'href="/manifest.webmanifest', f'href="{GATEWAY_PREFIX}/manifest.webmanifest'
    ).replace(
        'href="/favicon', f'href="{GATEWAY_PREFIX}/favicon'
    )
    # 注入 crypto.randomUUID polyfill (fnOS iframe 非安全上下文, 该 API 不可用)
    is_html_doc = text.lstrip().lower().startswith("<!doctype html")
    if is_html_doc and "crypto.randomUUID" not in text:
        polyfill = (
            '<script>'
            'if(!crypto.randomUUID){'
            'crypto.randomUUID=function(){'
            'return"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,function(c){'
            'var r=Math.random()*16|0,v=c==="x"?r:(r&0x3|0x8);return v.toString(16);});};}'
            '</script>'
        )
        text = text.replace("<head>", f"<head>{polyfill}", 1)
    # 注入 <base> 兜底 (相对路径)
    if is_html_doc and "<base" not in text:
        text = text.replace(
            "<head>",
            f"<head><base href=\"{GATEWAY_PREFIX}/\">", 1
        )
    # 部分插件前端用绝对路径 fetch('/plugins/...' / '/archived-sessions/...' / '/api/suggest-prompt')
    # 发请求; 在 /app/dsh 子路径入口下浏览器会解析到 fnOS 站点根, 被 nginx 回成 HTML SPA (issue #19, #24).
    # 把已知插件路由及用户扩展前缀 (gateway_prefixes.conf) 补上网关前缀; 同时兼容 Request 对象.
    extra = _load_extra_shim_prefixes()
    shim = (
        '<script>(function(){var P=' + json.dumps(GATEWAY_PREFIX) + ';var E=' + json.dumps(extra) + ';'
        'function m(p){if(p.indexOf("/plugins/")===0||p.indexOf("/archived-sessions/")===0||p==="/archived-sessions"||p==="/api/suggest-prompt"||p==="/api/suggest-prompt/generate")return true;'
        'for(var i=0;i<E.length;i++){var e=E[i];if(p===e||p.indexOf(e.charAt(e.length-1)==="/"?e:e+"/")===0)return true;}return false;}'
        'function f(u){if(typeof u!=="string"||u.charAt(0)!=="/"||u.charAt(1)==="/"||u===P||u.indexOf(P+"/")===0)return u;'
        'var p=u.split(/[?#]/,1)[0];return m(p)?P+u:u;}'
        'var of=window.fetch;window.fetch=function(i,o){'
        'if(typeof i==="string"){i=f(i);}'
        'else if(i&&typeof Request!=="undefined"&&i instanceof Request){'
        'try{var ru=new URL(i.url,location.href);if(ru.origin===location.origin){var np=f(ru.pathname+ru.search+ru.hash);if(np!==ru.pathname+ru.search+ru.hash){i=new Request(ru.origin+np,i);}}}catch(_e){}}'
        'return of.call(this,i,o);};'
        'var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=f(u);return xo.apply(this,arguments);};'
        '})();</script>'
    )
    text = text.replace("</head>", shim + "</head>", 1)
    return text.encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _proxy(self):
        """把请求转发到后端 127.0.0.1:DSH_PORT."""
        conn = None
        try:
            path = self.path
            raw_path, sep, query = path.partition("?")
            # dsh 0.3.0+ 自带 <base href="./">, 访问无尾斜杠 /app/dsh 会导致相对资源解析到 /app/*
            if raw_path == GATEWAY_PREFIX and self.command in ("GET", "HEAD"):
                loc = GATEWAY_PREFIX + "/" + (sep + query if sep else "")
                self.send_response(302)
                self.send_header("Location", loc)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if raw_path == GATEWAY_PREFIX:
                path = "/" + (sep + query if sep else "")
            elif path.startswith(GATEWAY_PREFIX + "/"):
                path = path[len(GATEWAY_PREFIX):]
            # WebSocket 升级请求走原始 socket 直通: http.client 对 101 的处理
            # 不可靠, 且必须保留 Connection: Upgrade / Upgrade 头才能让 Node 后端
            # 进入升级分支 (此前 Connection 被剥掉 → dsh 当普通 GET 回 404)
            if (self.headers.get("Upgrade") or "").lower() == "websocket":
                return self._ws_proxy(path)
            conn = http.client.HTTPConnection(*BACKEND, timeout=30)
            # 透传浏览器真实 Host/Origin (由 Origin / X-Forwarded-Host 还原 authority),
            # 保证 dsh isTrustedApiRequest 的 Origin.host === Host.host 校验成立。
            # 保留前缀剥离 (/app/dsh/... → /...) 与下方的 HTML 垫片注入。
            body = None
            length = self.headers.get("Content-Length")
            if length and length.isdigit():
                body = self.rfile.read(int(length))
            authority = _backend_authority(self.headers)
            headers = {}
            for k, v in self.headers.items():
                kl = k.lower()
                if kl in ("host", "connection", "keep-alive", "proxy-connection", "accept-encoding"):
                    continue
                headers[k] = v
            headers["Host"] = authority
            # 透传网关前缀, 便于上游/插件识别挂载点
            headers.setdefault("X-Forwarded-Prefix", GATEWAY_PREFIX)
            # 本机回环请求强制不压缩，防止 dsh 开启 gzip 后 _rewrite_html 解码失败漏注垫片
            headers["Accept-Encoding"] = "identity"
            conn.request(self.command, path, body=body, headers=headers)
            resp = conn.getresponse()
            ctype = resp.getheader("Content-Type", "").lower()
            is_html = "text/html" in ctype
            no_body = self.command == "HEAD" or resp.status in (204, 304) or (100 <= resp.status < 200)
            # 转发状态行 + 响应头
            self.send_response(resp.status)
            backend_cl = None
            for k, v in resp.getheaders():
                kl = k.lower()
                if kl == "content-length":
                    backend_cl = v
                    continue
                if kl in ("transfer-encoding", "connection", "keep-alive"):
                    continue
                if kl == "location":
                    if v == "/":
                        v = GATEWAY_PREFIX + "/"
                    elif v.startswith("/") and not v.startswith(GATEWAY_PREFIX + "/"):
                        v = GATEWAY_PREFIX + v
                    self.send_header(k, v)
                    continue
                self.send_header(k, v)
            if no_body:
                self.end_headers()
                return
            if is_html:
                data = _rewrite_html(resp.read())
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if data:
                    self.wfile.write(data)
            else:
                # 非 HTML 响应采用分块流式透传，兼容 SSE (text/event-stream) 与大文件下载
                if backend_cl is not None:
                    self.send_header("Content-Length", backend_cl)
                else:
                    self.send_header("Connection", "close")
                    self.close_connection = True
                self.end_headers()
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    if "text/event-stream" in ctype:
                        self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # 客户端在流式响应/SSE 期间主动断开，不视为后端故障，避免刷屏 proxy.log
            self.close_connection = True
        except Exception as e:
            _log(f"502 {self.command} {self.path}: {e}")
            try:
                self.send_response(502)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Connection", "close")
                self.close_connection = True
                self.end_headers()
                self.wfile.write(str(e).encode())
            except Exception:
                pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    def _ws_proxy(self, path):
        """WebSocket 升级请求: 原始 socket 直通后端, 不经 http.client.

        手工组转发请求 (剥网关前缀, Host 与 Origin 同源透传, Connection/Upgrade 原样保留),
        透传后端 101 响应后进入双向字节流中继; 非 101 (如 404) 原样转发给客户端.
        """
        backend = None
        code = 502
        try:
            backend = socket.create_connection(BACKEND, timeout=30)
            lines = [f"{self.command} {path} HTTP/1.1"]
            authority = _backend_authority(self.headers)
            for k, v in self.headers.items():
                if k.lower() in ("host", "connection", "upgrade", "content-length"):
                    continue
                lines.append(f"{k}: {v}")
            lines.append(f"Host: {authority}")
            lines.append(f"X-Forwarded-Prefix: {GATEWAY_PREFIX}")
            lines.append("Connection: Upgrade")
            lines.append(f"Upgrade: {self.headers.get('Upgrade')}")
            backend.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin1"))
            # 读后端响应头 (逐字节兜底, 不多读 body)
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = backend.recv(4096)
                if not chunk:
                    break
                buf += chunk
            head, _, rest = buf.partition(b"\r\n\r\n")
            head_lines = head.split(b"\r\n")
            status_line = head_lines[0].decode("latin1")
            parts = status_line.split(" ", 2)
            code = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 502
            self.send_response(code, parts[2] if len(parts) > 2 else "")
            for h in head_lines[1:]:
                k, _, v = h.partition(b":")
                self.send_header(k.decode("latin1").strip(), v.decode("latin1").strip())
            self.end_headers()
            if code == 101:
                if rest:
                    self.wfile.write(rest)
                self.close_connection = True
                _relay(self.connection, backend)
            else:
                if rest:
                    self.wfile.write(rest)
        except Exception as e:
            try:
                self.send_response(502)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(str(e).encode())
            except Exception:
                pass
        finally:
            try:
                if backend and code != 101:
                    backend.close()
            except Exception:
                pass

    def do_GET(self):  # noqa: N802
        self._proxy()

    def do_POST(self):  # noqa: N802
        self._proxy()

    def do_PUT(self):  # noqa: N802
        self._proxy()

    def do_DELETE(self):  # noqa: N802
        self._proxy()

    def do_OPTIONS(self):  # noqa: N802
        self._proxy()

    def do_HEAD(self):  # noqa: N802
        self._proxy()

    def log_message(self, *args):
        pass


class UnixServer(ThreadingHTTPServer):
    address_family = socket.AF_UNIX
    allow_reuse_address = True


def main():
    if os.path.exists(SOCK_PATH):
        os.remove(SOCK_PATH)
    server = UnixServer(SOCK_PATH, Handler)
    print(f"dsh proxy: {SOCK_PATH} -> 127.0.0.1:{DSH_PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
