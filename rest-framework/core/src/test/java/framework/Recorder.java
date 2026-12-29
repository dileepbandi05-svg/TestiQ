package framework;

import io.qameta.allure.Allure;
import io.restassured.filter.Filter;
import io.restassured.filter.FilterContext;
import io.restassured.http.Header;
import io.restassured.response.Response;
import io.restassured.specification.FilterableRequestSpecification;
import io.restassured.specification.FilterableResponseSpecification;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Sees every request that Rest Assured sends: refuses changes in production, and keeps what was really sent and answered. */
final class Recorder implements Filter {
  private static final int LONGEST = 100_000;

  /** What one test did. */
  static final class Record {
    final List<Map<String, Object>> steps = new ArrayList<>();
    final List<Map<String, Object>> calls = new ArrayList<>();
    final StringBuilder evidence = new StringBuilder();
  }
  private static final ThreadLocal<Record> NOW = ThreadLocal.withInitial(Record::new);
  static Record take() { Record done = NOW.get(); NOW.remove(); return done; }

  static void step(String title, String error) { step(title, error, 0); }
  private static void step(String title, String error, long time) {
    Map<String, Object> step = new LinkedHashMap<>();
    step.put("title", Masking.mask(title));
    step.put("durationMs", time);
    if (error != null) step.put("error", Masking.mask(error));
    NOW.get().steps.add(step);
  }

  @Override public Response filter(FilterableRequestSpecification request, FilterableResponseSpecification expected, FilterContext context) {
    String title = request.getMethod() + " " + request.getURI();
    if (ApiConfig.readOnly() && !Auth.Tokens.SIGNING_IN.get() && !List.of("GET", "HEAD", "OPTIONS").contains(request.getMethod().toUpperCase())) {
      String reason = "This is production. The request was not sent, because this run was started without permission to change data.";
      step(title, reason);
      throw new AssertionError(title + ": " + reason);
    }
    long started = System.nanoTime();
    Response response;
    try { response = context.next(request, expected); } catch (RuntimeException | Error e) { step(title, String.valueOf(e.getMessage()), since(started)); throw e; } catch (Throwable e) {
      // Rest Assured throws connection problems without declaring them.
      step(title, e.getClass().getSimpleName() + ": " + e.getMessage(), since(started));
      throw new AssertionError(Masking.mask(title + ": no answer. " + e.getClass().getSimpleName() + ": " + e.getMessage()), e);
    }
    long time = since(started);
    // What the server gave out must not be readable either.
    if (Auth.Tokens.SIGNING_IN.get()) step("Sign in: " + title + " answered " + response.statusCode(), null, time);
    else step(title + " answered " + response.statusCode() + " in " + time + " ms", null, time);
    Map<String, Object> call = new LinkedHashMap<>();
    call.put("method", request.getMethod().toUpperCase());
    call.put("path", routeOf(request));
    call.put("status", response.statusCode());
    call.put("durationMs", time);
    NOW.get().calls.add(call);
    String text = Masking.mask(title + "\n" + headers(request.getHeaders()) + "\n" + body(request.getBody() != null ? request.getBody() : request.getFormParams().isEmpty() ? null : request.getFormParams()))
      + "\n\n" + Masking.mask(response.statusLine() + " (" + time + " ms)\n" + headers(response.getHeaders()) + "\n" + body(response.asString()));
    if (NOW.get().evidence.length() < 10 * LONGEST) NOW.get().evidence.append(text).append("\n\n----------------------------------------\n\n");
    Allure.attachment(Masking.mask(request.getMethod() + " " + pathOf(request.getURI()) + " " + response.statusCode()), "text/plain", text);
    return response;
  }
  private static long since(long started) { return (System.nanoTime() - started) / 1_000_000; }

  /** The path below the address of the API. */
  private static String pathOf(String uri) {
    String base = URI.create(ApiConfig.baseUrl()).getRawPath(), path = URI.create(uri).getRawPath();
    path = base != null && base.length() > 1 && path.startsWith(base) ? path.substring(base.length()) : path;
    return path.isEmpty() ? "/" : path;
  }
  /** The path as the test wrote it, with {id} instead of a value. */
  private static String routeOf(FilterableRequestSpecification request) {
    String route = request.getUserDefinedPath();
    if (route == null || !route.startsWith("/")) return pathOf(request.getURI());
    route = route.replaceAll("[?#].*$", "");
    return route.length() > 500 ? route.substring(0, 500) : route;
  }
  private static String headers(Iterable<Header> headers) {
    StringBuilder out = new StringBuilder();
    for (Header h : headers) out.append(h.getName()).append(": ").append(Masking.isPrivate(h.getName()) ? Masking.MASK : h.getValue()).append('\n');
    return out.toString();
  }
  private static String body(Object body) {
    if (body == null) return "";
    String text = Json.pretty(String.valueOf(body));
    return text.indexOf('\0') >= 0 ? "[not text]" : text.length() > LONGEST ? text.substring(0, LONGEST) + "\n[cut]" : text;
  }
}
