package framework;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.testng.IMethodInstance;
import org.testng.ITestNGMethod;
import org.testng.ITestResult;

/** Decides which tests and which rows of data belong to a run. */
final class Rows {
  /** The groups of the suite that runs, or none for everything. */
  private static volatile List<String> groups = List.of();
  /** Single tests that were chosen. */
  private static final List<Only> ONLY = new ArrayList<>();
  /** Tests with data, none of which belongs to this run. TestNG calls them skipped, but nothing was skipped. */
  private static final Set<String> WITHOUT_ROWS = ConcurrentHashMap.newKeySet();
  static boolean withoutRows(ITestResult r) { return r.getParameterIndex() < 0 && WITHOUT_ROWS.contains(r.getTestClass().getRealClass().getName() + "." + r.getMethod().getMethodName()); }
  private record Only(String type, String title) {}
  static { for (JsonNode one : Json.parse(ApiConfig.env("QORVEX_ONLY").isEmpty() ? "[]" : ApiConfig.env("QORVEX_ONLY"))) ONLY.add(new Only(one.path("class").asText(), one.path("title").asText())); }
  private static final String BETWEEN = " \u203a ";

  private Rows() {}

  static String titleOf(ITestNGMethod m) { return m.getDescription() == null || m.getDescription().isBlank() ? m.getMethodName() : m.getDescription().trim(); }
  static String rowOf(Object[] parameters) {
    if (parameters == null || parameters.length == 0) return "";
    String text = String.valueOf(parameters[0]).replaceAll("^\"|\"$|\\s+(?=\\s)", "");
    return BETWEEN + (text.length() > 200 ? text.substring(0, 200) : text);
  }
  static void only(String... included) { groups = List.of(included); }
  private static List<String> chosen(ITestNGMethod m) { return ONLY.stream().filter(o -> o.type.equals(m.getTestClass().getRealClass().getName())).map(Only::title).toList(); }
  /** The chosen tests, together with the tests that they depend on. */
  static List<IMethodInstance> wanted(List<IMethodInstance> all) {
    Set<ITestNGMethod> wanted = new HashSet<>();
    for (IMethodInstance m : all) if (wanted(m.getMethod())) add(m.getMethod(), all, wanted);
    return all.stream().filter(m -> wanted.contains(m.getMethod())).toList();
  }
  private static void add(ITestNGMethod m, List<IMethodInstance> all, Set<ITestNGMethod> wanted) {
    if (!wanted.add(m)) return;
    List<String> before = List.of(m.getMethodsDependedUpon());
    for (IMethodInstance other : all) if (before.contains(other.getMethod().getQualifiedName()) || before.contains(other.getMethod().getTestClass().getRealClass().getName() + "." + other.getMethod().getMethodName())) add(other.getMethod(), all, wanted);
  }
  private static boolean wanted(ITestNGMethod m) { return ONLY.isEmpty() || chosen(m).stream().anyMatch(t -> t.equals(titleOf(m)) || t.startsWith(titleOf(m) + BETWEEN)); }

  static <T> Object[][] select(ITestNGMethod m, Collection<T> rows, Function<T, Collection<String>> groupsOf) {
    List<String> chosen = chosen(m);
    Object[][] selected = rows.stream().filter(r -> groups.isEmpty() || groupsOf.apply(r).stream().anyMatch(groups::contains))
      .filter(r -> ONLY.isEmpty() || chosen.isEmpty() || chosen.contains(titleOf(m)) || chosen.contains(Masking.mask(titleOf(m) + rowOf(new Object[] {r}))))
      .map(r -> new Object[] {r}).toArray(Object[][]::new);
    if (selected.length == 0 && !rows.isEmpty()) WITHOUT_ROWS.add(m.getTestClass().getRealClass().getName() + "." + m.getMethodName());
    return selected;
  }
}
