"""python -m syncsim [scenario ids] [--keep]: runs scenarios against the local stack (all by
default). --keep leaves the users and local databases in place for debugging."""

import sys
import time

from .scenario import Runner, ScenarioFailed, load, scenario_ids
from .stack import Stack


def main(argv: list[str]) -> int:
    keep = "--keep" in argv
    ids = [a for a in argv if not a.startswith("--")] or scenario_ids()
    stack = Stack.load()
    failed = 0
    for scenario_id in ids:
        started = time.monotonic()
        runner = Runner(stack, load(scenario_id))
        try:
            runner.run(keep)
            print(f"pass {scenario_id} ({time.monotonic() - started:.1f} s)")
        except ScenarioFailed as err:
            failed += 1
            print(f"FAIL {scenario_id}\n{err}\n")
            if keep:
                print(f"  databases: {runner.root}\n  users: {runner.users}")
    print(f"{len(ids) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
