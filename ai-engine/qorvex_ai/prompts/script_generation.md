Write one Playwright test file in TypeScript. Answer with a single ```ts code block and nothing else.
- Start with: import { test, expect } from '@playwright/test';
- No other imports. No require, process, eval, page.evaluate, waitForTimeout or fixed waits.
- Open pages with relative paths such as page.goto('/login'). The base address is configured elsewhere.
- Use getByRole, getByLabel or getByPlaceholder. When the data lists elements, use exactly those locators. When an element you need is not listed, use the most likely role and name and write "// TODO: check this locator" at the end of that line.
- After each important action check the visible result with await expect(...).
- Never write real passwords. Use test data from the data, or values such as 'wrong-password'.
- Use test.describe only if there are several tests.
