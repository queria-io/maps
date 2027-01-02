"""Read-only JSON-lines bridge. No TCP listener and no credentials sent to the browser."""

import base64
import json
import os
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

from botocore.exceptions import ClientError
from private_maps import target
from release import client

lock = threading.Lock()


def read(req):
    key, method, header = req[1:]
    if not re.fullmatch(
        r"(datapackage(?:-[a-f0-9-]+)?\.json|(?:catalog|rest|tables|commits)/[\w.=/\-]+|assets/[a-f0-9]{64})",
        key,
    ):
        return [403, "", 0]
    args = target(key)
    if method == "HEAD":
        return [200, "", client().head_object(**args)["ContentLength"]]
    if method != "GET" or (key.startswith("assets/") and not header):
        return [403, "", 0]
    if header:
        m = re.fullmatch("bytes=([0-9]+)-([0-9]+)", header)
        if not m or not 0 <= int(m[2]) - int(m[1]) < 32 << 20:
            return [416, "", 0]
        args["Range"] = header
    obj = client().get_object(**args)
    if obj["ContentLength"] > 32 << 20:
        obj["Body"].close()
        return [413, "", 0]
    body = obj["Body"].read()
    if len(body) != obj["ContentLength"]:
        raise OSError("short read")
    return [206 if header else 200, base64.b64encode(body).decode(), len(body)]


def respond(req):
    try:
        result = read(req)
    except ClientError as error:
        result = [error.response["ResponseMetadata"]["HTTPStatusCode"], "", 0]
    except Exception:  # noqa: BLE001 - always answer without exposing private endpoints
        result = [502, "", 0]
    with lock:
        print(json.dumps([req[0], *result]), flush=True)


if __name__ == "__main__":
    if not os.environ["ATLAS_BUCKET"].endswith("-private"):
        raise ValueError("private bucket required")
    client()
    with ThreadPoolExecutor(12) as pool:
        for line in sys.stdin:
            pool.submit(respond, json.loads(line))
