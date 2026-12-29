package framework;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;

/** Builds a request body from a file, a model or nothing. */
public final class Payload {
  private final ObjectNode root;

  private Payload(JsonNode root) {
    if (!(root instanceof ObjectNode object)) throw new IllegalArgumentException("A payload must be a JSON object.");
    this.root = object;
  }
  public static Payload empty() { return new Payload(Json.MAPPER.createObjectNode()); }
  /** A file below src/test/resources, for example data/member.json. */
  public static Payload from(String file) { return new Payload(Json.resource(file)); }
  public static Payload of(Object model) { return new Payload(Json.MAPPER.valueToTree(model)); }

  /** Sets a value. A dot leads into an object: set("address.city", "Pune"). */
  public Payload set(String path, Object value) { parent(path).set(last(path), Json.MAPPER.valueToTree(value)); return this; }
  public Payload without(String path) { parent(path).remove(last(path)); return this; }

  private ObjectNode parent(String path) {
    ObjectNode at = root;
    String[] names = path.split("\\.");
    for (int i = 0; i < names.length - 1; i++) at = at.get(names[i]) instanceof ObjectNode inner ? inner : at.putObject(names[i]);
    return at;
  }
  private static String last(String path) { return path.substring(path.lastIndexOf('.') + 1); }
  @Override public String toString() { return root.toString(); }

  /** Fills in {{names}}. Inside JSON each value stays one text, whatever characters it has. */
  static String resolve(String body) {
    if (!body.contains("{{")) return body;
    try { return resolve(Json.parse(body)).toString(); } catch (IllegalArgumentException notJson) { return Context.resolve(body); }
  }
  private static JsonNode resolve(JsonNode node) {
    if (node instanceof TextNode text) return TextNode.valueOf(Context.resolve(text.textValue()));
    if (node instanceof ObjectNode object) { for (var field : object.properties()) field.setValue(resolve(field.getValue())); }
    if (node instanceof ArrayNode array) for (int i = 0; i < array.size(); i++) array.set(i, resolve(array.get(i)));
    return node;
  }
}
