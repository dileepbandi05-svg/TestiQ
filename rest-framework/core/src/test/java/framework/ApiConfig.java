package framework;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.MissingNode;
import java.util.Iterator;

/** Where the tests run. Addresses, accounts and secrets come from the environment in TEST IQ, never from a file. */
public final class ApiConfig {
  private static final JsonNode SETTINGS = Json.resourceOr("config/environments.json", "{}");
  private static final JsonNode SECRETS = Json.parse(env("QORVEX_SECRETS").isEmpty() ? "{}" : env("QORVEX_SECRETS"));

  private ApiConfig() {}

  public static String environment() { return env("QORVEX_ENVIRONMENT"); }
  public static String username() { return needed("user name", env("QORVEX_USERNAME")); }
  public static String password() { return needed("password", env("QORVEX_PASSWORD")); }
  /** The setting apiBaseUrl, or the address of the environment. */
  public static String baseUrl() {
    String own = setting("apiBaseUrl").asText("");
    return needed("address", own.isEmpty() ? env("QORVEX_BASE_URL") : own).replaceAll("/+$", "");
  }
  /** True for production, unless someone allowed requests that change data for this run. */
  public static boolean readOnly() { return "true".equals(env("QORVEX_READ_ONLY")); }

  /** A value of config/environments.json: that of this environment, or the one under "default". */
  public static JsonNode setting(String key) {
    for (Iterator<String> names = SETTINGS.fieldNames(); names.hasNext(); ) {
      String name = names.next();
      if (name.equalsIgnoreCase(environment()) && SETTINGS.get(name).has(key)) return SETTINGS.get(name).get(key);
    }
    JsonNode all = SETTINGS.path("default").path(key);
    return all.isMissingNode() ? MissingNode.getInstance() : all;
  }
  /** A secret of the environment. */
  public static String secret(String name) {
    if (!SECRETS.has(name)) throw new IllegalStateException("The environment \"" + environment() + "\" has no secret " + name + ".");
    return SECRETS.get(name).asText();
  }
  static boolean hasSecret(String name) { return SECRETS.has(name); }
  static Iterable<JsonNode> secrets() { return SECRETS; }

  static String env(String name) { String value = System.getenv(name); return value == null ? "" : value; }
  private static String needed(String what, String value) {
    if (value.isEmpty()) throw new IllegalStateException("The environment \"" + environment() + "\" has no " + what + ".");
    return value;
  }
}
