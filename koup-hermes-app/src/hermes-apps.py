# Runs inside the Python of Hermes and uses the app connections Hermes brings along. Hermes itself is not changed.
# One question as JSON comes in, one answer as JSON goes out. "home" is the folder of the person or bot it is for.
import json, logging, os, sys

ask = json.load(sys.stdin)
answer_to = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)  # Whatever Hermes prints must not end up in the answer.
logging.disable(logging.CRITICAL)
os.umask(0o077)
sys._hermes_pin_default_home = True
import hermes_bootstrap  # noqa: finds the parts of the installed Hermes, so it comes before the change of home
os.makedirs(ask["home"], exist_ok=True)
os.environ["HERMES_HOME"] = ask["home"]
# Without this, homes can end up sharing a single account.
os.environ["HERMES_SHARED_AUTH_DIR"] = os.path.join(ask["home"], "shared")


def gateway(new=False):
    from tools.connectors.managed import managed_client
    return managed_client(creates_guest=new, initiator="desktop_page")


def portal():
    from tools.connectors.portal.client import PortalConnectorClient
    return PortalConnectorClient()


def catalog():
    apps = portal().public_catalog().model_dump(by_alias=True, mode="json")
    return next(value for value in apps.values() if isinstance(value, list))


def start():
    """The sign-in link of one app. With an id, that same account is signed in again."""
    again = {"reinitiate": True, "connection_id": ask["id"]} if ask.get("id") else {}
    found = gateway(new=True).connections([ask["app"]], **again)["results"][0]
    return {key: found.get(key) for key in ("status", "connect_url", "connection_id", "status_reason", "instruction")}


def status():
    row = gateway().account_status(ask["id"])
    return {"status": row["status"] if row else "gone"}


def tools():
    listed = portal().tools(ask["app"]).model_dump(by_alias=True, mode="json")["tools"]
    listed = [tool for tool in listed if not tool.get("deprecated")]
    client, schemas = gateway(), {}
    for at in range(0, len(listed), 20):
        schemas.update(client.schemas([tool["slug"] for tool in listed[at:at + 20]])["schemas"])
    return [{"name": tool["slug"], "description": (schemas.get(tool["slug"]) or {}).get("description") or tool.get("description") or "",
             "inputSchema": (schemas.get(tool["slug"]) or {}).get("input_schema"), "changes": tool.get("facet") != "read"} for tool in listed]


def call():
    from tools.connectors.gateway.client import PlannedCall
    return gateway().execute([PlannedCall(position=0, name=ask["tool"], connector=ask["app"], tool=ask["tool"], arguments=ask["args"])])[0]


def remove():
    portal().delete_account(ask["id"])
    return {}


try:
    out = {"ok": {"catalog": catalog, "start": start, "status": status, "tools": tools, "call": call, "remove": remove}[ask["do"]]()}
except Exception as error:
    out = {"error": {"code": str(getattr(error, "code", "") or type(error).__name__), "message": str(error)[:500], "status": getattr(error, "status", None)}}
json.dump(out, answer_to, default=str)
answer_to.close()
