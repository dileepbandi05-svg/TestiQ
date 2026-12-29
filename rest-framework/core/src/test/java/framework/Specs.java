package framework;

import io.restassured.builder.RequestSpecBuilder;
import io.restassured.config.HttpClientConfig;
import io.restassured.config.RestAssuredConfig;
import io.restassured.specification.RequestSpecification;
import java.time.Duration;

/** The request specification that every request starts from. */
public final class Specs {
  private Specs() {}

  public static RequestSpecification base() {
    Duration limit = Duration.ofMillis(ApiConfig.setting("timeoutMs").asInt(30_000));
    return new RequestSpecBuilder().setBaseUri(ApiConfig.baseUrl()).setAccept("application/json, */*").addHeader("User-Agent", "TEST-IQ")
      .setConfig(RestAssuredConfig.config().httpClient(HttpClientConfig.httpClientConfig().connectTimeout(limit).readTimeout(limit)))
      .build();
  }
}
