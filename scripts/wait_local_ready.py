"""Wait for the local web entry point and its API/database proxy before reporting startup."""
import json
from http.client import HTTPException
import sys
import time
from urllib.request import ProxyHandler, build_opener


def wait_for_site(web_port=3000, timeout_seconds=90):
    base = f'http://127.0.0.1:{web_port}'
    opener = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + timeout_seconds
    pending = 'web interface'
    while time.monotonic() < deadline:
        try:
            pending = 'web interface'
            with opener.open(base + '/', timeout=2) as response:
                home = response.read(65536)
                html = response.headers.get_content_type() == 'text/html'
            if html and b'id="root"' in home:
                pending = 'API and database through the web interface'
                with opener.open(base + '/api/v1/ready', timeout=2) as response:
                    result = json.loads(response.read(4096)) if response.headers.get_content_type() == 'application/json' else None
                if result == {'status': 'ready'}:
                    return
        except (OSError, HTTPException, ValueError):
            pass
        time.sleep(min(.25, max(0, deadline - time.monotonic())))
    raise TimeoutError('Local startup timed out waiting for ' + pending + '. See .cache/logs.')


if __name__ == '__main__':
    try:
        wait_for_site()
    except TimeoutError as error:
        sys.exit(str(error))
