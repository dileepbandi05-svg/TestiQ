package keywords;

import framework.KeywordTests.Keyword;
import java.util.Map;
import services.HomeService;

/** Keywords of this project, for steps that several tables need. */
public final class Library {
  public static final Map<String, Keyword> KEYWORDS = Map.of(
    "the application answers", (state, target, value) -> new HomeService().home().send().status(200));

  private Library() {}
}
