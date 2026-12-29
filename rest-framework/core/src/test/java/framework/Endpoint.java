package framework;

/** An address of the API with its method. Parts such as {id} are filled in by the call. */
public record Endpoint(String method, String path, boolean secured) {
  public static Endpoint get(String path) { return new Endpoint("GET", path, true); }
  public static Endpoint post(String path) { return new Endpoint("POST", path, true); }
  public static Endpoint put(String path) { return new Endpoint("PUT", path, true); }
  public static Endpoint patch(String path) { return new Endpoint("PATCH", path, true); }
  public static Endpoint delete(String path) { return new Endpoint("DELETE", path, true); }
  /** For an endpoint that needs no sign-in. */
  public Endpoint open() { return new Endpoint(method, path, false); }

  /** Reads "POST /api/members". */
  public static Endpoint of(String text) {
    String[] parts = text.trim().split("\\s+", 2);
    if (parts.length < 2 || !parts[0].matches("(?i)GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE") || !parts[1].startsWith("/")) throw new IllegalArgumentException("Write an endpoint as \"POST /api/members\", not \"" + text + "\".");
    return new Endpoint(parts[0].toUpperCase(), parts[1], true);
  }
  @Override public String toString() { return method + " " + path; }
}
