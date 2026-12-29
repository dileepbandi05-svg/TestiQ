package framework;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** Reads and writes JSON and the files below src/test/resources. */
public final class Json {
  static final ObjectMapper MAPPER = new ObjectMapper().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);

  private Json() {}

  public static JsonNode parse(String text) {
    try { return MAPPER.readTree(text); } catch (JsonProcessingException e) { throw new IllegalArgumentException("This is not valid JSON: " + e.getOriginalMessage()); }
  }
  public static String write(Object value) {
    try { return MAPPER.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e.getOriginalMessage()); }
  }
  static String pretty(String text) {
    try { return MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(MAPPER.readTree(text)); } catch (JsonProcessingException e) { return text; }
  }
  public static String text(String path) {
    String text = textOr(path, null);
    if (text == null) throw new IllegalArgumentException("There is no file src/test/resources/" + path + ".");
    return text;
  }
  public static JsonNode resource(String path) {
    try { return parse(text(path)); } catch (IllegalArgumentException e) { throw new IllegalArgumentException(path + ": " + e.getMessage()); }
  }
  static JsonNode resourceOr(String path, String otherwise) { return parse(textOr(path, otherwise)); }
  private static String textOr(String path, String otherwise) {
    try (InputStream in = Json.class.getClassLoader().getResourceAsStream(path)) {
      return in == null ? otherwise : new String(in.readAllBytes(), StandardCharsets.UTF_8).replace("\uFEFF", "");
    } catch (IOException e) { throw new IllegalStateException(e); }
  }
}
