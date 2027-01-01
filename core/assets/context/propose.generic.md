
## Example

Look at `crucible.yaml`, the adapter's manifest under `.crucible/adapters/`, and the
project's existing tests for the runner name and the form a `target` takes. Do not guess
it from the programming language.

````markdown
## ORC-shipping-fee-001: An order just below the limit pays shipping

**Given** an order of 49.99
**When** the shipping fee is calculated
**Then** the fee is 4.99

```yaml crucible-binding
requirement: REQ-shipping-fee-1
kind: unit
runner: <a runner from crucible.yaml>
target: <the test's address, in the form the adapter uses>
```
````

The test it names calls the real function with 49.99 and expects exactly 4.99. Its
neighbours check an order of 50.00, which ships free, and a negative total, which is
refused.
