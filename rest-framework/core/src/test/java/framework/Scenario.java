package framework;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.testng.ITestNGMethod;

/**
 * A request and what must come back, written as data. The files are lists of
 * { "name", "groups", "kind", "before", "auth", "path", "query", "headers", "body", "status", "fields", "schema", "maxMs" }.
 */
public record Scenario(String name, List<String> groups, String kind, List<Before> before, String auth, Map<String, String> path, Map<String, String> query, Map<String, String> headers,
                       JsonNode body, List<Integer> status, Map<String, Object> fields, List<String> has, String schema, Long maxMs) {
  /** A request that must succeed first, and the values it keeps. */
  public record Before(String endpoint, Map<String, String> path, JsonNode body, Map<String, String> save) {}

  /** The scenarios of a file that belong to this run. The kind is positive, negative or null for both. */
  public static Object[][] rows(ITestNGMethod method, String file, String kind) {
    List<Scenario> all = new ArrayList<>();
    for (Object[] row : TestData.json(file, Scenario.class)) if (kind == null || kind.equals(((Scenario) row[0]).kind)) all.add((Scenario) row[0]);
    return Rows.select(method, all, s -> s.groups == null ? List.of() : s.groups);
  }

  /** Sends the prepared call with the values of this scenario and checks the answer. */
  public ApiResponse run(Call call) {
    if (status == null || status.isEmpty()) throw new IllegalArgumentException(name + ": a scenario needs the status that is expected.");
    for (Before b : before == null ? List.<Before>of() : before) {
      Call first = Call.to(Endpoint.of(b.endpoint));
      if (b.path != null) b.path.forEach(first::path);
      if (b.body != null) first.body(b.body);
      ApiResponse answer = first.send().status(200, 201, 202, 204);
      if (b.save != null) b.save.forEach(answer::save);
    }
    if ("none".equals(auth)) call.withoutAuth();
    else if ("invalid".equals(auth)) call.auth(Auth.bearer("not-a-valid-token"));
    if (path != null) path.forEach(call::path);
    if (query != null) query.forEach(call::query);
    if (headers != null) headers.forEach(call::header);
    if (body != null && !body.isNull()) call.body(body);
    ApiResponse answer = call.send().status(status.stream().mapToInt(Integer::intValue).toArray());
    if (schema != null) answer.schema(schema);
    if (fields != null) fields.forEach((at, value) -> answer.field(at, value));
    if (has != null) has.forEach(answer::has);
    if (maxMs != null) answer.under(maxMs);
    return answer;
  }
  @Override public String toString() { return name; }
}
