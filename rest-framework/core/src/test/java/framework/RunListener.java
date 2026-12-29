package framework;

import io.restassured.RestAssured;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.testng.IConfigurationListener;
import org.testng.IExecutionListener;
import org.testng.IMethodInstance;
import org.testng.IMethodInterceptor;
import org.testng.ITestContext;
import org.testng.ITestListener;
import org.testng.ITestResult;

/** Tells TEST IQ what really happened. TestNG finds it through META-INF/services. */
public final class RunListener implements ITestListener, IExecutionListener, IMethodInterceptor, IConfigurationListener {
  private static final String EVENTS = ApiConfig.env("QORVEX_EVENTS_FILE");

  @Override public void onExecutionStart() { RestAssured.replaceFiltersWith(new Recorder()); }

  @Override public List<IMethodInstance> intercept(List<IMethodInstance> methods, ITestContext context) {
    Rows.only(context.getIncludedGroups());
    return Rows.wanted(methods);
  }
  @Override public void onTestStart(ITestResult r) { Recorder.take(); send("begin", r, "running"); }
  @Override public void onTestSuccess(ITestResult r) { send("end", r, "passed"); }
  @Override public void onTestFailure(ITestResult r) { send("end", r, "failed"); }
  @Override public void onTestFailedWithTimeout(ITestResult r) { send("end", r, "timed_out"); }
  @Override public void onTestSkipped(ITestResult r) { if (!Rows.withoutRows(r)) send("end", r, "skipped"); }
  /** A broken preparation only skips the tests after it. It must not look as if nothing was wrong. */
  @Override public void onConfigurationFailure(ITestResult r) { send("end", r, "failed"); }

  static void tellHidden(String value) { write(Map.of("type", "hide", "value", value)); }

  private static void send(String type, ITestResult r, String status) {
    Map<String, Object> event = new LinkedHashMap<>();
    event.put("type", type);
    event.put("key", r.getTestClass().getRealClass().getName() + "." + r.getMethod().getMethodName() + "#" + r.getParameterIndex() + "." + r.getMethod().getCurrentInvocationCount() * (r.getMethod().getInvocationCount() > 1 ? 1 : 0));
    event.put("file", "api/src/test/java/" + r.getTestClass().getRealClass().getName().replace('.', '/') + ".java");
    event.put("title", Masking.mask((r.getMethod().isTest() ? "" : "Preparation: ") + Rows.titleOf(r.getMethod()) + Rows.rowOf(r.getParameters())));
    event.put("status", status);
    if (type.equals("end")) {
      Recorder.Record done = Recorder.take();
      event.put("durationMs", Math.max(0, r.getEndMillis() - r.getStartMillis()));
      Throwable e = r.getThrowable();
      if (e != null) {
        StringWriter stack = new StringWriter();
        e.printStackTrace(new PrintWriter(stack));
        event.put("message", Masking.mask(e.getMessage() == null ? e.toString() : e instanceof AssertionError ? e.getMessage() : e.getClass().getSimpleName() + ": " + e.getMessage()));
        event.put("stack", Masking.mask(stack.toString()));
      }
      event.put("steps", done.steps);
      event.put("calls", done.calls);
      event.put("evidence", done.evidence.toString());
    }
    write(event);
  }
  private static synchronized void write(Map<String, ?> event) {
    if (EVENTS.isEmpty()) return;
    try { Files.write(Path.of(EVENTS), (Json.write(event) + "\n").getBytes(StandardCharsets.UTF_8), StandardOpenOption.CREATE, StandardOpenOption.APPEND); } catch (IOException e) { throw new IllegalStateException("The result could not be reported: " + e.getMessage()); }
  }
}
