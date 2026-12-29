package framework;

import static io.restassured.module.jsv.JsonSchemaValidator.matchesJsonSchema;

import io.restassured.response.Response;
import java.util.Arrays;
import java.util.stream.Collectors;
import org.hamcrest.CoreMatchers;
import org.hamcrest.Matcher;
import org.hamcrest.StringDescription;

/** An answer with its checks. Every check appears as a step in the results. */
public final class ApiResponse {
  private final Endpoint endpoint;
  private final Response response;

  ApiResponse(Endpoint endpoint, Response response) { this.endpoint = endpoint; this.response = response; }

  public ApiResponse status(int... allowed) {
    int actual = response.statusCode();
    String wanted = Arrays.stream(allowed).mapToObj(String::valueOf).collect(Collectors.joining(" or "));
    return check("The status is " + wanted, Arrays.stream(allowed).anyMatch(s -> s == actual) ? null : "it was " + actual + ". The answer: " + shortened(response.asString()));
  }
  /** Checks a value, for example field("members[0].name", equalTo("Asha")). */
  public ApiResponse field(String path, Matcher<?> matcher) {
    Object value = value(path);
    String error = null;
    if (!matcher.matches(value)) { StringDescription why = new StringDescription(); matcher.describeMismatch(value, why); error = why.toString(); }
    return check(path + " is " + StringDescription.toString(matcher), error);
  }
  /** Checks a value against a text, number or boolean. Texts may contain {{names}}. */
  public ApiResponse field(String path, Object expected) {
    Object wanted = expected instanceof String text ? Context.resolve(text) : expected;
    Object actual = value(path);
    boolean same = actual instanceof Number a && wanted instanceof Number b ? a.doubleValue() == b.doubleValue() : actual == null ? wanted == null : actual.equals(wanted) || wanted instanceof String && String.valueOf(actual).equals(wanted);
    return check(path + " is " + wanted, same ? null : "it was " + actual);
  }
  public ApiResponse has(String path) { return field(path, CoreMatchers.notNullValue()); }
  public ApiResponse contains(String text) {
    String wanted = Context.resolve(text);
    return check("The answer contains " + wanted, response.asString().contains(wanted) ? null : "it does not");
  }
  public ApiResponse header(String name, String expected) {
    String wanted = Context.resolve(expected), actual = response.header(name);
    return check("The header " + name + " contains " + wanted, actual != null && actual.contains(wanted) ? null : "it was " + actual);
  }
  /** Checks the answer against a JSON schema below src/test/resources, for example schemas/member.json. */
  public ApiResponse schema(String file) {
    var schema = matchesJsonSchema(Json.text(file));
    String body = response.asString();
    if (schema.matches(body)) return check("The answer fits " + file, null);
    // The reasons of the validator come first, because a long answer is cut off.
    StringDescription why = new StringDescription();
    schema.describeTo(why);
    schema.describeMismatch(body, why.appendText("\n"));
    return check("The answer fits " + file, shortened(why.toString()));
  }
  public ApiResponse under(long milliseconds) {
    long time = response.time();
    return check("The answer takes less than " + milliseconds + " ms", time < milliseconds ? null : "it took " + time + " ms");
  }
  /** Keeps a value for later requests, which use it as {{name}}. */
  public ApiResponse save(String name, String path) {
    Object value = value(path);
    check("Keep " + path + " as {{" + name + "}}", value == null ? "it has no value" : null);
    Context.set(name, String.valueOf(value));
    return this;
  }

  public int statusCode() { return response.statusCode(); }
  public <T> T as(Class<T> model) { return Json.MAPPER.convertValue(Json.parse(response.asString()), model); }
  @SuppressWarnings("unchecked") public <T> T value(String path) {
    try { return (T) response.jsonPath().get(path.replaceFirst("^\\$\\.?", "")); } catch (RuntimeException e) { throw new AssertionError(endpoint + ": the answer is not JSON, or \"" + path + "\" is not a path. " + shortened(response.asString())); }
  }
  /** Rest Assured's own response, for everything else. */
  public Response raw() { return response; }

  private ApiResponse check(String title, String error) {
    Recorder.step(title, error);
    if (error != null) throw new AssertionError(Masking.mask(endpoint + ": " + title + ", but " + error));
    return this;
  }
  private static String shortened(String text) { return text.length() > 1000 ? text.substring(0, 1000) + " [cut]" : text; }
}
