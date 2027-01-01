package com.crucible.conformance.multi;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.Test;

class GreeterTest {
  @Test
  void greetsByName() {
    assertEquals("Hello, Ada!", new Greeter().greet("Ada"));
  }

  @Test
  void failsOnPurpose() {
    assertEquals("Goodbye, Ada!", new Greeter().greet("Ada"));
  }

  @Test
  @Disabled("intentionally skipped")
  void skippedFeature() {}
}
