package test.iq.sample;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.InputType;
import android.util.Log;
import android.view.MotionEvent;
import android.widget.*;

/** A small membership app for the acceptance tests: sign in, a long list, a counter that is kept, a card to swipe and hold, a crash and a freeze. */
public class Main extends Activity {
  private LinearLayout box;

  @Override public void onCreate(Bundle state) { super.onCreate(state); signIn(); }

  private void page() {
    box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(40, 160, 40, 160);
    ScrollView scroll = new ScrollView(this);
    scroll.addView(box);
    setContentView(scroll);
  }
  private TextView text(String value, int id) { TextView t = new TextView(this); t.setText(value); t.setTextSize(20); if (id != 0) t.setId(id); box.addView(t); return t; }
  private void button(String name, Runnable action) { Button b = new Button(this); b.setAllCaps(false); b.setText(name); b.setOnClickListener(v -> action.run()); box.addView(b); }
  private EditText field(int id, String hint, int type) { EditText e = new EditText(this); e.setId(id); e.setHint(hint); e.setInputType(type); e.setSingleLine(); box.addView(e); return e; }

  private void signIn() {
    page();
    text("Sign in", 0);
    EditText user = field(R.id.user, "User name", InputType.TYPE_CLASS_TEXT);
    EditText password = field(R.id.password, "Password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    TextView message = text("", R.id.message);
    button("Continue", () -> {
      if (user.getText().toString().equals("sample.user") && password.getText().toString().equals("S@mple \"pass\" 1")) { Log.i("Sample", "signed in with " + password.getText()); message.postDelayed(this::members, 600); }
      else message.setText("Wrong user name or password");
    });
  }
  private void members() {
    page();
    SharedPreferences kept = getPreferences(MODE_PRIVATE);
    text("Members", 0);
    TextView count = text("Visits: " + kept.getInt("visits", 0), R.id.count);
    button("Count a visit", () -> { int n = kept.getInt("visits", 0) + 1; kept.edit().putInt("visits", n).commit(); count.setText("Visits: " + n); });
    button("Crash", () -> { throw new IllegalStateException("sample crash"); });
    button("Freeze", () -> { try { Thread.sleep(25000); } catch (InterruptedException e) { } });
    TextView card = text("Card", R.id.card);
    card.setPadding(0, 80, 0, 80);
    float[] from = new float[1];
    card.setOnLongClickListener(v -> { card.setText("Held"); return true; });
    card.setOnTouchListener((v, e) -> {
      if (e.getAction() == MotionEvent.ACTION_DOWN) from[0] = e.getX();
      if (e.getAction() == MotionEvent.ACTION_UP && Math.abs(e.getX() - from[0]) > 150) card.setText(e.getX() < from[0] ? "Swiped left" : "Swiped right");
      return false;
    });
    for (int i = 1; i <= 60; i++) text("Member " + i, 0);
    text("End of the list", 0).setContentDescription("end");
  }
}
