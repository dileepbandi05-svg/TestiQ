package framework;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Values that one request keeps for the next. Every test class, keyword test and scenario has its own. */
public final class Context {
  private static final ThreadLocal<Map<String, String>> VALUES = ThreadLocal.withInitial(HashMap::new);
  private static final Pattern NAME = Pattern.compile("\\{\\{\\s*([\\w.-]+)\\s*}}");
  private static final AtomicInteger COUNTER = new AtomicInteger();

  private Context() {}

  public static void set(String name, String value) {
    if (Masking.isPrivate(name)) Masking.hide(value);
    VALUES.get().put(name, value);
  }
  public static String get(String name) {
    String value = VALUES.get().get(name);
    if (value == null) throw new IllegalStateException("There is no value {{" + name + "}}. Keep it from an earlier answer with save(\"" + name + "\", ...), or add it as a secret or setting.");
    return value;
  }
  static void clear() { VALUES.get().clear(); }

  /** Puts values in place of {{username}}, {{password}}, {{unique}}, {{uuid}}, kept values, secrets and settings. */
  public static String resolve(String text) {
    if (text == null || !text.contains("{{")) return text;
    Matcher names = NAME.matcher(text);
    return names.replaceAll(m -> Matcher.quoteReplacement(value(m.group(1))));
  }
  private static String value(String name) {
    if (VALUES.get().containsKey(name)) return VALUES.get().get(name);
    switch (name) {
      case "username": return ApiConfig.username();
      case "password": return ApiConfig.password();
      case "uuid": return UUID.randomUUID().toString();
      case "unique": return Long.toString(System.currentTimeMillis(), 36) + Integer.toString(COUNTER.getAndIncrement(), 36);
      default:
        if (ApiConfig.hasSecret(name)) return ApiConfig.secret(name);
        if (ApiConfig.setting(name).isValueNode()) return ApiConfig.setting(name).asText();
        return get(name);
    }
  }
}
