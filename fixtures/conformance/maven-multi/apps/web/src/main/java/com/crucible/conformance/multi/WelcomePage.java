package com.crucible.conformance.multi;

/** Lives in another module than {@link Greeter} and cannot compile or run without it. */
public class WelcomePage {
  public String render(String name) {
    return "<h1>" + new Greeter().greet(name) + "</h1>";
  }
}
