package framework;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVRecord;

/** Rows for a data provider of TestNG. Each row becomes a test of its own. */
public final class TestData {
  private TestData() {}

  /** A row of a CSV file. */
  public record Row(Map<String, String> values) {
    /** The value of a column, with {{names}} filled in. */
    public String get(String column) {
      if (!values.containsKey(column)) throw new IllegalArgumentException("There is no column \"" + column + "\". There are: " + String.join(", ", values.keySet()) + ".");
      return Context.resolve(values.get(column));
    }
    @Override public String toString() { return values.values().stream().findFirst().orElse(""); }
  }
  static List<Row> rows(String file) {
    try {
      List<Row> rows = new ArrayList<>();
      for (CSVRecord r : CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).setIgnoreSurroundingSpaces(true).setIgnoreEmptyLines(true).get().parse(new StringReader(Json.text(file)))) {
        if (!r.isConsistent()) throw new IllegalArgumentException(file + ": row " + (r.getRecordNumber() + 1) + " has " + r.size() + " values, which does not fit the first line.");
        rows.add(new Row(new java.util.LinkedHashMap<>(r.toMap())));
      }
      return rows;
    } catch (IOException e) { throw new IllegalArgumentException(file + ": " + e.getMessage()); }
  }
  /** A CSV file below src/test/resources. Its first line names the columns. */
  public static Object[][] csv(String file) { return rows(file).stream().map(r -> new Object[] {r}).toArray(Object[][]::new); }
  /** A JSON file with a list. Each entry becomes a model, for example json("data/members.json", Member.class). */
  public static <T> Object[][] json(String file, Class<T> model) {
    JsonNode all = Json.resource(file);
    if (!all.isArray()) throw new IllegalArgumentException(file + " must hold a list.");
    List<Object[]> rows = new ArrayList<>();
    for (JsonNode one : all) rows.add(new Object[] {Json.MAPPER.convertValue(one, model)});
    return rows.toArray(Object[][]::new);
  }
}
