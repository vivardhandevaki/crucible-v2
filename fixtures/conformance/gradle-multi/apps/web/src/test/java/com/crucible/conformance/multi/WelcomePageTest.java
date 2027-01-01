package com.crucible.conformance.multi;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class WelcomePageTest {
  @Test
  void welcomesByName() {
    assertEquals("<h1>Hello, Ada!</h1>", new WelcomePage().render("Ada"));
  }
}
