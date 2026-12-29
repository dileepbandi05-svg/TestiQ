package tests;

import framework.ApiTest;
import framework.TestData;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;
import services.HomeService;

public class HomeTest extends ApiTest {
  private final HomeService home = new HomeService();

  @DataProvider public Object[][] limits() { return TestData.csv("data/home.csv"); }

  @Test(description = "The application answers", dataProvider = "limits", groups = {"smoke", "sanity", "functional", "regression"})
  public void answers(TestData.Row row) {
    home.home().send().status(200).under(Long.parseLong(row.get("milliseconds")));
  }
}
