package framework;

import static io.restassured.RestAssured.given;

import com.fasterxml.jackson.databind.JsonNode;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** How a request signs in. The usual way is the setting "auth" of config/environments.json. */
@FunctionalInterface
public interface Auth {
  RequestSpecification apply(RequestSpecification request);

  static Auth none() { return r -> r; }
  static Auth basic() { return r -> basic(ApiConfig.username(), ApiConfig.password()).apply(r); }
  static Auth basic(String username, String password) {
    return r -> {
      String credentials = Base64.getEncoder().encodeToString((username + ":" + password).getBytes(StandardCharsets.UTF_8));
      Masking.hide(credentials);
      return r.header("Authorization", "Basic " + credentials);
    };
  }
  static Auth bearer(String token) { return r -> { Masking.hide(token); return r.header("Authorization", "Bearer " + token); }; }
  /** A key from the secrets of the environment, sent in a header. */
  static Auth apiKey(String header, String secret) { return r -> r.header(header, ApiConfig.secret(secret)); }

  /** none, basic, bearer (with "secret"), apiKey (with "header" and "secret"), login or oauth2 (with "path" and "token"). */
  static Auth configured() {
    JsonNode auth = ApiConfig.setting("auth");
    switch (auth.path("type").asText("none")) {
      case "none": return none();
      case "basic": return basic();
      case "bearer": return r -> bearer(ApiConfig.secret(auth.path("secret").asText())).apply(r);
      case "apiKey": return apiKey(auth.path("header").asText("X-API-Key"), auth.path("secret").asText());
      case "login": case "oauth2": return r -> bearer(Tokens.of(auth)).apply(r);
      default: throw new IllegalStateException("config/environments.json: the auth type \"" + auth.path("type").asText() + "\" does not exist.");
    }
  }

  /** Signs in once and uses the token for all tests of the run. */
  final class Tokens {
    private static final Map<String, String> KNOWN = new ConcurrentHashMap<>();
    static final ThreadLocal<Boolean> SIGNING_IN = ThreadLocal.withInitial(() -> false);

    private Tokens() {}

    static String of(JsonNode auth) { return KNOWN.computeIfAbsent(auth.toString(), key -> fetch(auth)); }

    private static String fetch(JsonNode auth) {
      SIGNING_IN.set(true);
      try {
        RequestSpecification request = given().spec(Specs.base());
        String kind = auth.path("credentials").asText("oauth2".equals(auth.path("type").asText()) ? "client" : "json");
        switch (kind) {
          case "basic": request = basic().apply(request); break;
          case "client": request.contentType(ContentType.URLENC).formParam("grant_type", "client_credentials")
              .formParam("client_id", ApiConfig.secret(auth.path("clientId").asText("client_id"))).formParam("client_secret", ApiConfig.secret(auth.path("clientSecret").asText("client_secret"))); break;
          case "form": request.contentType(ContentType.URLENC).formParam(auth.path("userField").asText("username"), ApiConfig.username()).formParam(auth.path("passwordField").asText("password"), ApiConfig.password()); break;
          default: request.contentType(ContentType.JSON).body(Json.write(Map.of(auth.path("userField").asText("username"), ApiConfig.username(), auth.path("passwordField").asText("password"), ApiConfig.password())));
        }
        Response answer = request.request(auth.path("method").asText("POST"), auth.path("path").asText());
        String field = auth.path("token").asText("access_token");
        String token = answer.statusCode() < 300 ? answer.jsonPath().getString(field) : null;
        if (token == null || token.isEmpty()) throw new IllegalStateException("The sign-in at " + auth.path("path").asText() + " answered " + answer.statusCode() + " without a value for \"" + field + "\".");
        Masking.hide(token);
        return token;
      } finally { SIGNING_IN.set(false); }
    }
  }
}
