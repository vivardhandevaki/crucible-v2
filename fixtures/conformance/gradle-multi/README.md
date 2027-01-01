# gradle-multi

Gradle conformance fixture for a project split into modules (issue #85).

- `greeter` holds the code and a passing, a failing and a skipped test.
- `apps/web` is a nested module. Its code and its test need `greeter`.

`GreeterTest#failsOnPurpose` fails on purpose. Drive the fixture through the
adapter with `gradle` installed: see `java-junit-gradle-multi.script.json`.
