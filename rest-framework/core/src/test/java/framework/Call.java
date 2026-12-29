package framework;

import static io.restassured.RestAssured.given;

import com.fasterxml.jackson.databind.JsonNode;
import io.restassured.http.ContentType;
import io.restassured.specification.RequestSpecification;
import java.util.LinkedHashMap;
import java.util.Map;

/** One request. All texts may contain {{username}} and the like. */
public final class Call {
  private final Endpoint endpoint;
  private final Map<String, String> path = new LinkedHashMap<>();
  private final Map<String, String> query = new LinkedHashMap<>();
  private final Map<String, String> headers = new LinkedHashMap<>();
  private Auth auth;
  private String body;
  private Map<String, String> form;

  Call(Endpoint endpoint) { this.endpoint = endpoint; this.auth = endpoint.secured() ? Auth.configured() : Auth.none(); }
  public static Call to(Endpoint endpoint) { return new Call(endpoint); }

  public Call path(String name, Object value) { path.put(name, String.valueOf(value)); return this; }
  public Call query(String name, Object value) { query.put(name, String.valueOf(value)); return this; }
  public Call header(String name, String value) { headers.put(name, value); return this; }
  public Call auth(Auth other) { auth = other; return this; }
  public Call withoutAuth() { return auth(Auth.none()); }
  /** A payload, a model or any other object that becomes JSON. A text is sent as it is. */
  public Call body(Object value) {
    body = value == null ? null : value instanceof String text ? text : value instanceof Payload || value instanceof JsonNode ? value.toString() : Json.write(value);
    return this;
  }
  public Call form(Map<String, String> values) { form = values; return this; }

  public ApiResponse send() {
    RequestSpecification request = auth.apply(given().spec(Specs.base()));
    path.forEach((name, value) -> request.pathParam(name, Context.resolve(value)));
    query.forEach((name, value) -> request.queryParam(name, Context.resolve(value)));
    headers.forEach((name, value) -> request.header(name, Context.resolve(value)));
    if (form != null) { request.contentType(ContentType.URLENC); form.forEach((name, value) -> request.formParam(name, Context.resolve(value))); }
    if (body != null) request.contentType(ContentType.JSON).body(Payload.resolve(body));
    return new ApiResponse(endpoint, request.request(endpoint.method(), endpoint.path()));
  }
}
