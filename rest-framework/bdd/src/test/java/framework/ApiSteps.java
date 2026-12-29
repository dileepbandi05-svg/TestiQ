package framework;

import io.cucumber.java.en.Given;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

/** Steps that every feature file can use. Your own steps belong into the package steps. */
public class ApiSteps {
  private final KeywordTests.State state = new KeywordTests.State();
  private String body;

  @Given("the caller is not signed in") public void anonymous() { set("auth", "none", ""); }
  @Given("the header {string} is {string}") public void header(String name, String value) { set("header", name, value); }
  @Given("the query parameter {string} is {string}") public void query(String name, String value) { set("query", name, value); }
  @Given("the path parameter {string} is {string}") public void path(String name, String value) { set("path", name, value); }
  @Given("the body") public void body(String json) { body = json; }
  @When("the request {string} is sent") public void send(String endpoint) { set("send", endpoint, body == null ? "" : body); body = null; }
  @Then("the status is {int}") public void status(int status) { state.answer().status(status); }
  @Then("{string} is {string}") public void field(String path, String value) { state.answer().field(path, value); }
  @Then("{string} has a value") public void has(String path) { state.answer().has(path); }
  @Then("the answer contains {string}") public void contains(String text) { state.answer().contains(text); }
  @Then("the answer fits the schema {string}") public void schema(String file) { state.answer().schema(file); }
  @Then("the answer takes less than {int} ms") public void under(int ms) { state.answer().under(ms); }
  @Then("{string} is kept as {string}") public void save(String path, String name) { state.answer().save(name, path); }

  private void set(String keyword, String target, String value) { KeywordTests.builtIn(keyword).run(state, target, value); }
}
