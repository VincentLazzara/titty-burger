"""Scenario driver: runs tools/fixtures/sync-scenarios/<id>.json against the local stack.

The format and the rules every driver follows are in tools/fixtures/sync-scenarios/schema.json and
docs/dev-plan/02 "Scenario fixtures".
"""

from __future__ import annotations

import json
import shutil
import tempfile
import uuid
from pathlib import Path

from jsonschema import Draft202012Validator

from .client import Account, Device, Offline, SessionInvalid, SyncStopped
from .hlc import uuid7
from .stack import REPO, HttpError, NetworkError, Stack
from .worker import Worker

SCENARIOS = REPO / "tools" / "fixtures" / "sync-scenarios"
NETWORK_STEPS = {"sync", "push", "pull", "upload", "interrupt_upload", "download", "full_resync"}


class ScenarioFailed(AssertionError):
    pass


def validator() -> Draft202012Validator:
    return Draft202012Validator(json.loads((SCENARIOS / "schema.json").read_text()))


def load(scenario_id: str) -> dict:
    """Reads a scenario and checks it against schema.json."""
    scenario = json.loads((SCENARIOS / f"{scenario_id}.json").read_text())
    errors = [f"{list(e.absolute_path)}: {e.message}" for e in validator().iter_errors(scenario)]
    if errors:
        raise ScenarioFailed(f"{scenario_id} does not match schema.json:\n" + "\n".join(errors[:5]))
    return scenario


def scenario_ids() -> list[str]:
    return sorted(p.stem for p in SCENARIOS.glob("*.json") if p.name != "schema.json")


class Runner:
    def __init__(self, stack: Stack, scenario: dict, root: Path | None = None):
        self.stack = stack
        self.scenario = scenario
        self.root = root or Path(tempfile.mkdtemp(prefix=f"syncsim-{scenario['id']}-"))
        self.users: dict[str, dict] = {}
        self.devices: dict[str, Device] = {}
        self.refs: dict[str, str] = {}
        self.worker: Worker | None = None
        self.log: list[str] = []
        self._sessions: dict[str, str] = {}

    # -- setup and teardown -----------------------------------------------------------------

    def setup(self) -> None:
        for name in self.scenario["users"]:
            email = f"syncsim-{uuid.uuid4().hex[:12]}-{name.lower()}@saver.test"
            password = f"pw-{uuid.uuid4().hex}"
            uid = self.stack.create_user(email, password)
            self.users[name] = {"id": uid, "email": email, "password": password}
        self.worker = Worker(self.stack, {u["id"] for u in self.users.values()})
        for spec in self.scenario["devices"]:
            device = Device(
                self.stack, spec["name"], spec.get("platform", "mac"), self.root / spec["name"]
            )
            self.devices[spec["name"]] = device
            user = self.users[spec["user"]]
            device.sign_in(user["email"], user["password"])

    def teardown(self, keep: bool = False) -> None:
        for device in self.devices.values():
            device.close()
        if not keep:
            for user in self.users.values():
                try:
                    self.stack.delete_user(user["id"])
                except (HttpError, NetworkError):
                    pass
            shutil.rmtree(self.root, ignore_errors=True)

    def run(self, keep: bool = False) -> None:
        try:
            self.setup()
            for n, step in enumerate(self.scenario["steps"]):
                self.step(n, step)
            self.check(self.scenario.get("expect", []), "expect")
        finally:
            self.teardown(keep)

    # -- values -----------------------------------------------------------------------------

    def ref(self, name: str) -> str:
        """A ref names one uuid for the whole scenario; the first step that names it binds a new
        UUIDv7."""
        if name not in self.refs:
            self.refs[name] = uuid7()
        return self.refs[name]

    def resolve(self, value):
        """Replaces {"$ref"}, {"$user"} and {"$device"} placeholders."""
        if isinstance(value, dict):
            if "$ref" in value:
                return self.ref(value["$ref"])
            if "$user" in value:
                return self.users[value["$user"]]["id"] + value.get("suffix", "")
            if "$device" in value:
                return self.account(value["$device"], value.get("user")).device_id
            return {k: self.resolve(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.resolve(v) for v in value]
        return value

    def account(self, device: str, user: str | None = None) -> Account:
        dev = self.devices[device]
        if user is not None:
            return dev.account(self.users[user]["id"])
        if dev.active is None:
            raise ScenarioFailed(f"{device} has no signed-in account")
        return dev.active

    # -- steps ------------------------------------------------------------------------------

    def step(self, n: int, step: dict) -> None:
        kind = step["do"]
        where = f"step {n} ({kind}{' ' + step['device'] if 'device' in step else ''})"
        self.log.append(where)
        try:
            if kind in NETWORK_STEPS:
                try:
                    self._network_step(step)
                except (Offline, SessionInvalid, SyncStopped, NetworkError) as err:
                    self.log.append(f"  {type(err).__name__}: nothing more was sent")
            else:
                getattr(self, f"_do_{kind}")(step)
        except ScenarioFailed as err:
            raise ScenarioFailed(f"{self.scenario['id']} {where}: {err}") from None
        except Exception as err:
            raise ScenarioFailed(
                f"{self.scenario['id']} {where}: {type(err).__name__}: {err}"
            ) from err

    def _network_step(self, step: dict) -> None:
        acc = self.account(step["device"])
        kind = step["do"]
        if kind == "sync":
            acc.sync()
        elif kind == "push":
            acc.push()
        elif kind == "pull":
            acc.pull()
        elif kind == "full_resync":
            acc.full_resync(step.get("page_limit"), step.get("stop_after_pages"))
            if not acc.store.get("snapshot"):
                acc.pull()
        elif kind in ("upload", "interrupt_upload"):
            asset = self.ref(step["asset"]) if "asset" in step else None
            acc.upload(asset, interrupt=kind == "interrupt_upload")
        elif kind == "download":
            acc.download(
                self.ref(step["asset"]) if "asset" in step else None,
                self.ref(step["item"]) if "item" in step else None,
            )

    def _do_create(self, step: dict) -> None:
        acc = self.account(step["device"])
        if step["entity"] == "user_settings":
            # The one user_settings row's id is the user's id (WP-10.28).
            self.refs.setdefault(step["ref"], acc.user_id)
        acc.write(step["entity"], self.ref(step["ref"]), self.resolve(step["fields"]))

    _do_update = _do_create

    def _do_delete(self, step: dict) -> None:
        self.account(step["device"]).delete(step["entity"], self.ref(step["ref"]))

    def _do_restore(self, step: dict) -> None:
        self.account(step["device"]).restore(self.ref(step["ref"]))

    def _do_purge(self, step: dict) -> None:
        self.account(step["device"]).purge(self.ref(step["ref"]))

    def _do_add_to_collection(self, step: dict) -> None:
        self.account(step["device"]).add_to_collection(
            self.ref(step["item"]),
            self.ref(step["collection"]),
            self.ref(step.get("ref") or f"_{uuid7()}"),
        )

    def _do_remove_from_collection(self, step: dict) -> None:
        self.account(step["device"]).remove_from_collection(
            self.ref(step["item"]), self.ref(step["collection"])
        )

    def _do_add_tag(self, step: dict) -> None:
        self.account(step["device"]).add_tag(
            self.ref(step["item"]), step["tag"], self.ref(step.get("ref") or f"_{uuid7()}")
        )

    def _do_remove_tag(self, step: dict) -> None:
        self.account(step["device"]).remove_tag(self.ref(step["item"]), step["tag"])

    def _do_edit_note(self, step: dict) -> None:
        acc = self.account(step["device"])
        name = step.get("ref")
        new_id = self.refs.get(name) if name else None
        rev = acc.edit_note(self.ref(step["item"]), step["body"], new_id or uuid7())
        if name:
            if name in self.refs and self.refs[name] != rev:
                raise ScenarioFailed(f"ref {name} is bound to another revision")
            self.refs[name] = rev

    def _do_resolve_conflict(self, step: dict) -> None:
        self.account(step["device"]).resolve_conflict(
            self.ref(step["item"]),
            self.ref(step.get("ref") or f"_{uuid7()}"),
            self.ref(step["keep"]) if "keep" in step else None,
            step.get("combine"),
        )

    def _do_attach_asset(self, step: dict) -> None:
        self.account(step["device"]).attach_asset(
            self.ref(step["item"]),
            self.ref(step["ref"]),
            step["role"],
            step["content"],
            self.resolve(step.get("fields", {})),
            step.get("cover", False),
        )

    def _do_drop_next_ack(self, step: dict) -> None:
        self.devices[step["device"]].drop_next_ack = True

    def _do_offline(self, step: dict) -> None:
        self.devices[step["device"]].online = False

    def _do_online(self, step: dict) -> None:
        self.devices[step["device"]].online = True

    def _do_clock_offset(self, step: dict) -> None:
        self.devices[step["device"]].clock_offset_ms = int(step["seconds"] * 1000)

    def _do_expire_session(self, step: dict) -> None:
        self.account(step["device"]).expire_session()

    def _do_sign_in(self, step: dict) -> None:
        user = self.users[step["user"]]
        self.devices[step["device"]].sign_in(user["email"], user["password"])

    def _do_switch_account(self, step: dict) -> None:
        device = self.devices[step["device"]]
        device.sign_out()
        user = self.users[step["user"]]
        device.sign_in(user["email"], user["password"])

    def _do_sign_out(self, step: dict) -> None:
        self.devices[step["device"]].sign_out()

    def _do_restart(self, step: dict) -> None:
        self.devices[step["device"]].restart()

    def _do_discard(self, step: dict) -> None:
        self.account(step["device"]).discard(step.get("kind"))

    def _do_retry(self, step: dict) -> None:
        self.account(step["device"]).retry()

    def _do_run_cron(self, step: dict) -> None:
        p = {"name": step["name"], "users": [u["id"] for u in self.users.values()]}
        if step["name"] in ("schedule_storage_gc", "schedule_mirror", "dispatch_due_reminders"):
            del p["users"]
        if "at" in step:
            p["now"] = step["at"]
        self.stack.service_rpc("test_run_cron", p)

    def _do_assistant(self, step: dict) -> None:
        change = {
            "client_change_id": str(uuid.uuid4()),
            "entity": step["entity"],
            "id": self.ref(step["ref"]),
            "op": "upsert",
            "fields": self.resolve(step["fields"]),
        }
        res = self.stack.rpc(
            "assistant_apply",
            {"protocol_version": 2, "changes": [change]},
            self._token(step["user"]),
        )
        ack = res["acks"][0]
        if ack["status"] != "applied":
            raise ScenarioFailed(f"assistant_apply answered {ack}")

    def _do_worker(self, step: dict) -> None:
        item = self.ref(step["item"]) if "item" in step else None
        action, queue = step["action"], step["queue"]
        if action == "claim":
            result = {"claimed": self.worker.claim(queue)}
        elif action == "complete":
            result = self.worker.complete(queue, item)
        else:
            result = self.worker.fail(
                queue,
                item,
                step.get("retryable", True),
                step.get("outcome"),
                step.get("error", "simulated"),
            )
        for key, expected in (step.get("result") or {}).items():
            if result.get(key) != expected:
                raise ScenarioFailed(
                    f"worker {action} {key}: expected {expected!r}, got {result!r}"
                )
        if (
            "result" not in step
            and action != "claim"
            and result.get("status") not in ("done", "queued", "failed")
        ):
            raise ScenarioFailed(f"worker {action}: {result}")

    def _do_check(self, step: dict) -> None:
        self.check(step["expect"], "check")

    # -- expectations -----------------------------------------------------------------------

    def check(self, expectations: list[dict], label: str) -> None:
        failures = []
        for n, exp in enumerate(expectations):
            for error in self._expect(exp):
                failures.append(f"{label}[{n}] {json.dumps(exp)}: {error}")
        if failures:
            raise ScenarioFailed("\n".join(failures))

    def _devices_of(self, exp: dict) -> list[str]:
        names = exp["device"]
        if names == "*":
            return list(self.devices)
        return names if isinstance(names, list) else [names]

    def _expect(self, exp: dict) -> list[str]:
        if "visible_to" in exp:
            return self._expect_visible(exp)
        if "job" in exp:
            return self._expect_job(exp)
        if "objects" in exp:
            return self._expect_objects(exp)
        if exp.get("server_row"):
            return self._expect_rows(exp, self._server_rows(exp), "server")
        errors = []
        for name in self._devices_of(exp):
            acc = self.account(name, exp.get("account"))
            for error in self._expect_device(exp, acc):
                errors.append(f"{name}: {error}")
        return errors

    def _expect_device(self, exp: dict, acc: Account) -> list[str]:
        errors = []
        if "entity" in exp or "asset_state" in exp or "local_bytes" in exp:
            errors += self._expect_rows(exp, self._device_rows(exp, acc), "local", acc)
        if "item" in exp:
            errors += self._expect_item(exp, acc)
        store = acc.store
        if "outbox_empty" in exp and (not store.outbox()) != exp["outbox_empty"]:
            errors.append(
                f"outbox: {[(o['entity'], o['op'], o['paused']) for o in store.outbox()]}"
            )
        if "outbox_status" in exp:
            got = {
                "pending": len(store.outbox(paused=False)),
                "paused": len(store.outbox(paused=True)),
            }
            if any(got[k] != v for k, v in exp["outbox_status"].items()):
                errors.append(f"outbox_status: {got}")
        if "needs_attention" in exp:
            kinds, want = acc.attention(), exp["needs_attention"]
            if (len(kinds) if isinstance(want, int) else kinds) != (
                want if isinstance(want, int) else sorted(want)
            ):
                errors.append(f"needs_attention: {kinds}")
        if "clock_skew_warning" in exp:
            skew = store.get("clock_skew_seconds")
            if (skew is not None) != exp["clock_skew_warning"]:
                errors.append(f"clock_skew_seconds: {skew}")
        if "upload_queue" in exp and len(store.uploads()) != exp["upload_queue"]:
            errors.append(f"upload_queue: {store.uploads()}")
        if "full_resyncs" in exp and store.get("full_resyncs", 0) != exp["full_resyncs"]:
            errors.append(f"full_resyncs: {store.get('full_resyncs', 0)}")
        if "active_account" in exp:
            dev = acc.device
            got = next(
                (n for n, u in self.users.items() if dev.active and u["id"] == dev.active.user_id),
                None,
            )
            if got != exp["active_account"]:
                errors.append(f"active_account: {got}")
        if "session" in exp and acc.session_state != exp["session"]:
            errors.append(f"session: {acc.session_state}")
        return errors

    def _device_rows(self, exp: dict, acc: Account) -> list[dict]:
        entity = exp.get("entity", "assets")
        if "ref" in exp:
            row = acc.store.row(entity, self.ref(exp["ref"]))
            return [row] if row else []
        where = self.resolve(exp.get("where", {}))
        return [
            r for r in acc.store.rows(entity) if all(_match(v, r.get(k)) for k, v in where.items())
        ]

    def _server_rows(self, exp: dict) -> list[dict]:
        entity = exp.get("entity", "assets")
        if "ref" in exp:
            filters = {"id": f"eq.{self.ref(exp['ref'])}"}
        else:
            filters = {}
            for key, value in self.resolve(exp["where"]).items():
                filters[key] = "is.null" if value is None else f"eq.{_scalar(value)}"
        return self.stack.select(entity, filters)

    def _expect_rows(
        self, exp: dict, rows: list[dict], label: str, acc: Account | None = None
    ) -> list[str]:
        errors = []
        if "count" in exp and len(rows) != exp["count"]:
            errors.append(f"{label} count {len(rows)}: {[r.get('id') for r in rows]}")
        if "absent" in exp and (not rows) != exp["absent"]:
            errors.append(f"{label} row {'exists' if rows else 'is absent'}")
        checks = {
            k: exp[k]
            for k in ("fields", "deleted", "purged", "asset_state", "local_bytes")
            if k in exp
        }
        if checks and not rows and not exp.get("absent"):
            errors.append(f"{label} row is absent")
        for row in rows:
            for key, value in self.resolve(exp.get("fields", {})).items():
                if not _match(value, row.get(key)):
                    errors.append(f"{label} {key} = {row.get(key)!r}, expected {value!r}")
            if "deleted" in exp and (row.get("deleted_at") is not None) != exp["deleted"]:
                errors.append(f"{label} deleted_at = {row.get('deleted_at')!r}")
            if "purged" in exp and (row.get("purged_at") is not None) != exp["purged"]:
                errors.append(f"{label} purged_at = {row.get('purged_at')!r}")
            if "asset_state" in exp and row.get("state") != exp["asset_state"]:
                errors.append(f"{label} asset state = {row.get('state')!r}")
            if (
                "local_bytes" in exp
                and (acc.store.get_bytes(row["id"]) is not None) != exp["local_bytes"]
            ):
                errors.append(f"local bytes of {row['id']}: {not exp['local_bytes']}")
        return errors

    def _expect_item(self, exp: dict, acc: Account) -> list[str]:
        item_id = self.ref(exp["item"])
        errors = []
        if "leaves" in exp or "leaf_bodies" in exp:
            from .client import leaves

            current = leaves(acc.revisions(item_id))
            if "leaves" in exp and len(current) != exp["leaves"]:
                errors.append(f"leaves: {len(current)}")
            bodies = sorted(r["body_md"] for r in current)
            if "leaf_bodies" in exp and bodies != sorted(exp["leaf_bodies"]):
                errors.append(f"leaf_bodies: {bodies}")
        if "conflict" in exp:
            got = (acc.store.row("items", item_id) or {}).get("conflict")
            if bool(got) != exp["conflict"]:
                errors.append(f"conflict: {got}")
        if "tags" in exp:
            got = sorted(
                {
                    r["tag_norm"]
                    for r in acc.store.rows("item_tags")
                    if r.get("item_id") == item_id and r.get("deleted_at") is None
                }
            )
            if got != sorted(exp["tags"]):
                errors.append(f"tags: {got}")
        if "collections" in exp:
            got = sorted(
                {
                    r["collection_id"]
                    for r in acc.store.rows("item_collections")
                    if r.get("item_id") == item_id and r.get("deleted_at") is None
                }
            )
            want = sorted(self.ref(c) for c in exp["collections"])
            if got != want:
                errors.append(f"collections: {got}, expected {want}")
        status_keys = [k for k in ("sync", "content", "available_offline") if k in exp]
        if status_keys:
            status = acc.item_status(item_id)
            for key in status_keys:
                if status[key] != exp[key]:
                    errors.append(f"{key}: {status[key]}")
        return errors

    def _token(self, user: str) -> str:
        if user not in self._sessions:
            u = self.users[user]
            self._sessions[user] = self.stack.sign_in(u["email"], u["password"]).access_token
        return self._sessions[user]

    def _expect_visible(self, exp: dict) -> list[str]:
        row_id = self.ref(exp["ref"])
        got = sorted(
            name
            for name in self.users
            if self.stack.select(exp["entity"], {"id": f"eq.{row_id}"}, self._token(name))
        )
        return [] if got == sorted(exp["visible_to"]) else [f"visible_to: {got}"]

    def _expect_job(self, exp: dict) -> list[str]:
        spec = exp["job"]
        jobs = self.stack.service_rpc(
            "test_jobs", {"item_id": self.ref(spec["item"]), "kind": spec["kind"]}
        )["jobs"]
        errors = []
        states = [j["state"] for j in jobs]
        if "job_states" in exp and states != exp["job_states"]:
            errors.append(f"job_states: {states}")
        if "job_state" in exp and (states[-1] if states else None) != exp["job_state"]:
            errors.append(f"job_state: {states}")
        if (
            "job_attempts" in exp
            and (jobs[-1]["attempts"] if jobs else None) != exp["job_attempts"]
        ):
            errors.append(f"job_attempts: {[j['attempts'] for j in jobs]}")
        return errors

    def _expect_objects(self, exp: dict) -> list[str]:
        spec = exp["objects"]
        uid = self.users[spec["user"]]["id"]
        names = [
            o["name"] for o in self.stack.list_objects(spec["bucket"], f"{uid}/") if o.get("id")
        ]
        return [] if len(names) == exp["count"] else [f"objects: {names}"]


def _scalar(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _match(expected, actual) -> bool:
    if isinstance(expected, dict) and expected.get("$not_null") is True:
        return actual is not None
    if isinstance(expected, bool) or isinstance(actual, bool):
        return expected is actual
    if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        return float(expected) == float(actual)
    if isinstance(expected, dict) and isinstance(actual, dict):
        return expected.keys() == actual.keys() and all(
            _match(v, actual[k]) for k, v in expected.items()
        )
    if isinstance(expected, list) and isinstance(actual, list):
        return len(expected) == len(actual) and all(
            _match(e, a) for e, a in zip(expected, actual, strict=True)
        )
    return expected == actual


def run_scenario(stack: Stack, scenario_id: str, keep: bool = False) -> Runner:
    runner = Runner(stack, load(scenario_id))
    runner.run(keep)
    return runner
