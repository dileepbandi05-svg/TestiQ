package framework;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Comparator;
import java.util.Set;
import java.util.concurrent.ConcurrentSkipListSet;
import java.util.regex.Pattern;

/** Keeps passwords, tokens and secrets out of logs, reports and evidence. */
public final class Masking {
  static final String MASK = "********";
  private static final Pattern PRIVATE = Pattern.compile("token|secret|passw|pwd|api[-_]?key|session|authorization|jwt|cookie|otp", Pattern.CASE_INSENSITIVE);
  private static final Pattern FIELD = Pattern.compile("(\"[\\w-]*(?:token|secret|password|passwd|api[-_]?key|authorization|jwt)[\\w-]*\"\\s*:\\s*)\"(?:[^\"\\\\]|\\\\.)*\"", Pattern.CASE_INSENSITIVE);
  // Longest first, so that no part of a longer secret is left over.
  private static final Set<String> HIDDEN = new ConcurrentSkipListSet<>(Comparator.comparingInt(String::length).reversed().thenComparing(Comparator.naturalOrder()));

  static {
    hide(ApiConfig.env("QORVEX_PASSWORD"));
    for (JsonNode secret : ApiConfig.secrets()) hide(secret.asText());
  }
  private Masking() {}

  public static boolean isPrivate(String name) { return PRIVATE.matcher(name).find(); }

  /** Never shows this value from now on. */
  public static void hide(String value) {
    if (value == null || value.length() < 3) return; // would blank out ordinary text
    String json = Json.write(value);
    json = json.substring(1, json.length() - 1);
    boolean added = false;
    for (String form : new String[] {value, json, URLEncoder.encode(value, StandardCharsets.UTF_8), URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20"), Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8))}) added |= HIDDEN.add(form);
    if (added) RunListener.tellHidden(value);
  }
  static String mask(String text) {
    if (text == null) return "";
    for (String value : HIDDEN) text = text.replace(value, MASK);
    return FIELD.matcher(text).replaceAll("$1\"" + MASK + "\"");
  }
}
