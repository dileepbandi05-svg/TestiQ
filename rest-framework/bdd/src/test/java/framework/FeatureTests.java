package framework;

import io.cucumber.testng.AbstractTestNGCucumberTests;
import io.cucumber.testng.FeatureWrapper;
import io.cucumber.testng.PickleWrapper;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.List;
import org.testng.ITestContext;
import org.testng.ITestNGMethod;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

/** Runs feature files. TestNG stays the runner, so suites, reports and evidence are the same as for other tests. */
public abstract class FeatureTests extends AbstractTestNGCucumberTests {
  @Override @Test(description = "Scenario", dataProvider = "ofThisRun", groups = {"smoke", "sanity", "functional", "negative", "regression"})
  public void runScenario(PickleWrapper scenario, FeatureWrapper feature) {
    Context.clear();
    super.runScenario(scenario, feature);
  }
  /** Tags such as @smoke say to which suites a scenario belongs. */
  @DataProvider public Object[][] ofThisRun(ITestNGMethod method, ITestContext context) {
    List<Object[]> all = Arrays.asList(super.scenarios(context));
    List<Object> wanted = Arrays.stream(Rows.select(method, all.stream().map(r -> r[0]).toList(), s -> ((PickleWrapper) s).getPickle().getTags().stream().map(t -> t.substring(1)).toList())).map(r -> r[0]).toList();
    return all.stream().filter(r -> wanted.contains(r[0])).toArray(Object[][]::new);
  }
}
