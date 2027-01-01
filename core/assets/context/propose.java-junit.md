
## Java and JUnit

- Put tests under `src/test/java/`, in the package of the class they test.
- Use `runner: junit` and the full class name plus the method:
  `target: com.example.shipping.ShippingFeeTest#orderAtTheLimitShipsFree`.
- Each approved test is a plain `@Test` method with a fixed name.
  `@ParameterizedTest`, `@TestFactory`, `@RepeatedTest` and overloaded methods cannot be
  addressed.
- A Spring or Testcontainers test also uses `runner: junit`; mark it
  `kind: integration`. Test a web endpoint through a request (for example with
  `MockMvc`), and check the status and the body.

### Example

`openspec/changes/<change>/specs/shipping/spec.md`:

```markdown
## ADDED Requirements

### Requirement: Shipping fee [REQ-shipping-fee-1]

The system SHALL charge 4.99 for shipping below an order total of 50.00, SHALL charge
nothing from 50.00 up, and SHALL refuse a negative order total.

#### Scenario: An order just below the limit

- **WHEN** the order total is 49.99
- **THEN** the shipping fee is 4.99
```

`openspec/changes/<change>/oracles.md`:

````markdown
# Oracles

## ORC-shipping-fee-001: An order just below the limit pays shipping

**Given** an order of 49.99
**When** the shipping fee is calculated
**Then** the fee is 4.99

```yaml crucible-binding
requirement: REQ-shipping-fee-1
kind: unit
runner: junit
target: com.example.shipping.ShippingFeeTest#orderJustBelowTheLimitPaysShipping
```

## ORC-shipping-fee-002: An order at the limit ships free

**Given** an order of 50.00
**When** the shipping fee is calculated
**Then** the fee is 0.00

```yaml crucible-binding
requirement: REQ-shipping-fee-1
kind: unit
runner: junit
target: com.example.shipping.ShippingFeeTest#orderAtTheLimitShipsFree
```

## ORC-shipping-fee-003: A negative order total is refused

**Given** an order of -0.01
**When** the shipping fee is calculated
**Then** it is refused with "order total must not be negative"

```yaml crucible-binding
requirement: REQ-shipping-fee-1
kind: unit
runner: junit
target: com.example.shipping.ShippingFeeTest#negativeOrderTotalIsRefused
```
````

`src/test/java/com/example/shipping/ShippingFeeTest.java`:

```java
package com.example.shipping;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

class ShippingFeeTest {
    private final ShippingFee shippingFee = new ShippingFee();

    @Test
    void orderJustBelowTheLimitPaysShipping() {
        assertEquals(new BigDecimal("4.99"), shippingFee.forOrder(new BigDecimal("49.99")));
    }

    @Test
    void orderAtTheLimitShipsFree() {
        assertEquals(new BigDecimal("0.00"), shippingFee.forOrder(new BigDecimal("50.00")));
    }

    @Test
    void negativeOrderTotalIsRefused() {
        IllegalArgumentException refused = assertThrows(
            IllegalArgumentException.class, () -> shippingFee.forOrder(new BigDecimal("-0.01")));
        assertEquals("order total must not be negative", refused.getMessage());
    }
}
```

The class does not exist yet, so add a placeholder. The tests then compile, run, and
fail because the behavior is missing.

`src/main/java/com/example/shipping/ShippingFee.java`:

```java
package com.example.shipping;

import java.math.BigDecimal;

public class ShippingFee {
    public BigDecimal forOrder(BigDecimal orderTotal) {
        throw new UnsupportedOperationException("not implemented yet");
    }
}
```
