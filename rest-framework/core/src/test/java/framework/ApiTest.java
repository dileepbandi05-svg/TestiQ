package framework;

import org.testng.annotations.BeforeClass;

/** The start of every test class. Values kept from answers are shared by the tests of one class. */
public abstract class ApiTest {
  @BeforeClass(alwaysRun = true) public final void freshValues() { Context.clear(); }
}
