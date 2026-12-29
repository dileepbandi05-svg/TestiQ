package framework;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import org.testng.ITestNGMethod;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

/**
 * Runs a table of keywords: a CSV file with the columns test, groups, keyword, target, value.
 * Rows without a test name belong to the test above. Mistakes in the table are reported before anything is sent.
 */
public abstract class KeywordTests extends ApiTest {
  @FunctionalInterface public interface Keyword { void run(State state, String target, String value); }

  /** The request in preparation and the last answer. */
  public static final class State {
    private final Map<String, String> path = new TreeMap<>(), query = new TreeMap<>(), headers = new TreeMap<>();
    private Auth auth;
    private String body;
    private ApiResponse answer;

    public ApiResponse answer() { if (answer == null) throw new IllegalStateException("Send a request first."); return answer; }
    public void send(Endpoint endpoint) {
      Call call = Call.to(endpoint);
      path.forEach(call::path); query.forEach(call::query); headers.forEach(call::header);
      if (auth != null) call.auth(auth);
      if (body != null) call.body(body);
      answer = call.send();
      path.clear(); query.clear(); headers.clear(); body = null;
    }
  }
  record Step(String keyword, String target, String value) {}
  record Table(String name, List<String> groups, List<Step> steps) { @Override public String toString() { return name; } }

  private static final Map<String, Keyword> BUILT_IN = new TreeMap<>(Map.ofEntries(
    Map.entry("send", (s, t, v) -> { if (!v.isEmpty()) s.body = bodyOf(v); s.send(Endpoint.of(t)); }),
    Map.entry("path", (s, t, v) -> s.path.put(t, v)), Map.entry("query", (s, t, v) -> s.query.put(t, v)), Map.entry("header", (s, t, v) -> s.headers.put(t, v)),
    Map.entry("body", (s, t, v) -> s.body = bodyOf(v.isEmpty() ? t : v)),
    Map.entry("auth", (s, t, v) -> s.auth = switch (t) { case "none" -> Auth.none(); case "basic" -> Auth.basic(); case "default" -> null; case "bearer" -> Auth.bearer(Context.resolve(v)); default -> throw new IllegalArgumentException("auth needs none, basic, bearer or default."); }),
    Map.entry("status", (s, t, v) -> s.answer().status(Integer.parseInt(v.isEmpty() ? t : v))),
    Map.entry("field", (s, t, v) -> s.answer().field(t, v)), Map.entry("has", (s, t, v) -> s.answer().has(t)), Map.entry("contains", (s, t, v) -> s.answer().contains(v.isEmpty() ? t : v)),
    Map.entry("header is", (s, t, v) -> s.answer().header(t, v)), Map.entry("schema", (s, t, v) -> s.answer().schema(t)), Map.entry("under", (s, t, v) -> s.answer().under(Long.parseLong(v.isEmpty() ? t : v))),
    Map.entry("save", (s, t, v) -> s.answer().save(v, t))));

  static Keyword builtIn(String name) { return BUILT_IN.get(name); }

  private final String file;
  private final Map<String, Keyword> known = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);

  protected KeywordTests(String file, Map<String, Keyword> own) { this.file = file; known.putAll(BUILT_IN); known.putAll(own); }

  @DataProvider public Object[][] tables(ITestNGMethod method) {
    List<Table> tables = new ArrayList<>();
    int line = 1;
    for (TestData.Row row : TestData.rows(file)) {
      line++;
      Map<String, String> v = row.values();
      if (!v.getOrDefault("test", "").isEmpty()) tables.add(new Table(v.get("test"), Arrays.stream(v.getOrDefault("groups", "").split("[ ;]+")).filter(g -> !g.isEmpty()).toList(), new ArrayList<>()));
      if (tables.isEmpty()) throw new IllegalArgumentException(file + ": row " + line + " has no test name.");
      Step step = new Step(v.getOrDefault("keyword", ""), v.getOrDefault("target", ""), v.getOrDefault("value", ""));
      if (!known.containsKey(step.keyword)) throw new IllegalArgumentException(file + ": row " + line + ": the keyword \"" + step.keyword + "\" does not exist. There are: " + String.join(", ", new TreeSet<>(known.keySet())) + ".");
      if (step.keyword.equalsIgnoreCase("send")) try { Endpoint.of(step.target); } catch (IllegalArgumentException e) { throw new IllegalArgumentException(file + ": row " + line + ": " + e.getMessage()); }
      tables.get(tables.size() - 1).steps.add(step);
    }
    return Rows.select(method, tables, Table::groups);
  }
  @Test(description = "Keyword test", dataProvider = "tables", groups = {"smoke", "sanity", "functional", "negative", "regression"})
  public void keywords(Object table) {
    Context.clear();
    State state = new State();
    for (Step step : ((Table) table).steps) known.get(step.keyword).run(state, step.target, step.value);
  }
  /** A file below src/test/resources, or JSON. */
  private static String bodyOf(String value) { return value.endsWith(".json") ? Json.text(value) : value; }
}
