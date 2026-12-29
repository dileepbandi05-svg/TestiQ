package framework;

/** A group of endpoints that belong together. Its methods prepare calls, and the test completes and sends them. */
public abstract class ApiService {
  protected Call to(Endpoint endpoint) { return new Call(endpoint); }
}
