import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;
export const RESERVED = ['username', 'password', 'uuid', 'timestamp'];
const OPERATORS = ['equals', 'not_equals', 'contains', 'not_contains', 'matches', 'greater', 'less', 'exists', 'not_exists'];

/** What a result must look like. `target` is a JSON path, a header or a column. */
class Check {
  @IsIn(OPERATORS)
  operator: string;
  @IsOptional() @IsString() @MaxLength(300)
  target?: string;
  @IsOptional() @IsString() @MaxLength(5000)
  value?: string;
}
export class ApiCheck extends Check {
  @IsIn(['status', 'time', 'header', 'json', 'body'])
  type: string;
}
export class DatabaseCheck extends Check {
  /** `value` looks at the first row, `every` at all rows. */
  @IsIn(['rows', 'time', 'value', 'every'])
  type: string;
}
/** Keeps a value of the answer as {{name}} for the tests that follow in the same run. */
class Extract {
  @Matches(VARIABLE, { message: 'A variable name has letters, digits and _ only.' })
  name: string;
  @IsString() @Length(1, 300)
  path: string;
}
export class ApiExtract extends Extract {
  @IsIn(['json', 'header'])
  from: string;
}
export class ColumnExtract extends Extract {
  @IsIn(['column'])
  from: string;
}
export class RequestHeader {
  @Matches(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/, { message: 'A header name is not valid.' })
  @Matches(/^(?!(host|content-length|transfer-encoding|connection|upgrade)$)/i, { message: 'This header is set by the worker.' })
  name: string;
  @IsString() @MaxLength(5000) @Matches(/^[^\r\n]*$/, { message: 'A header value has one line.' })
  value: string;
}
/** One HTTP request to the environment. */
export class RequestDefinition {
  @IsIn(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
  method: string;
  /** Added to the environment's address, e.g. /users?active=true */
  @IsString() @MaxLength(2000) @Matches(/^\/(?!\/)[^\s#]*$/, { message: 'The path must begin with one slash and have no spaces.' })
  path: string;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => RequestHeader)
  headers: RequestHeader[];
  /** 'basic' sends the environment's test account. */
  @IsIn(['none', 'basic'])
  auth: string;
  @IsIn(['none', 'json', 'form', 'text'])
  bodyType: string;
  @IsString() @MaxLength(100_000)
  body: string;
  @IsInt() @Min(100) @Max(120_000)
  /** Time limit of one request. */
  timeoutMs: number;
  @IsBoolean()
  followRedirects: boolean;
  /** False accepts self-signed certificates of test systems. */
  @IsBoolean()
  verifyCertificate: boolean;
}
export class ApiDefinition extends RequestDefinition {
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one check. A test without a check proves nothing.' }) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ApiCheck)
  checks: ApiCheck[];
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ApiExtract)
  extract: ApiExtract[];
}
export class DatabaseDefinition {
  /** One statement that only reads. */
  @IsString() @MaxLength(20_000) @Matches(/\S/, { message: 'Write a query.' })
  sql: string;
  @IsInt() @Min(100) @Max(120_000)
  timeoutMs: number;
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one check. A test without a check proves nothing.' }) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => DatabaseCheck)
  checks: DatabaseCheck[];
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ColumnExtract)
  extract: ColumnExtract[];
}

export const FIGURES = ['average', 'median', 'p95', 'p99', 'max', 'errors', 'throughput'];
export class PerformanceCheck extends Check {
  /** Times in ms, `errors` in percent of all requests, `throughput` in requests per second. */
  @IsIn(FIGURES)
  type: string;
}
/** Sends one request again and again, as many people at the same time. */
export class PerformanceDefinition extends RequestDefinition {
  @IsInt() @Min(1) @Max(200)
  users: number;
  @IsInt() @Min(1) @Max(600)
  durationSeconds: number;
  /** The users start one after the other during this time. */
  @IsInt() @Min(0) @Max(600)
  rampUpSeconds: number;
  /** What a user waits between an answer and the next request. */
  @IsInt() @Min(0) @Max(60_000)
  pauseMs: number;
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one check. A test without a check proves nothing.' }) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PerformanceCheck)
  checks: PerformanceCheck[];
}
export const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
/** Opens one page, compares its picture with the approved one, and looks for barriers. */
export class VisualDefinition {
  @IsString() @MaxLength(2000) @Matches(/^\/(?!\/)\S*$/, { message: 'The path must begin with one slash and have no spaces.' })
  path: string;
  /** Uses the environment's login address and test account. */
  @IsBoolean()
  signIn: boolean;
  @IsInt() @Min(320) @Max(3840)
  width: number;
  @IsInt() @Min(320) @Max(2160)
  height: number;
  /** The whole page, not only what fits into the window. */
  @IsBoolean()
  fullPage: boolean;
  /** CSS selector of something that appears when the page is ready. */
  @IsOptional() @IsString() @MaxLength(500)
  waitFor?: string;
  /** CSS selectors of parts that always differ, such as a date. They are covered in the picture. */
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @Length(1, 500, { each: true })
  hide: string[];
  @IsBoolean()
  compare: boolean;
  /** How much of the picture may differ, in percent. */
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  tolerance: number;
  /** Accessibility problems of this impact or worse fail the test. */
  @IsIn(['off', ...IMPACTS])
  accessibility: string;
  @IsInt() @Min(1000) @Max(120_000)
  timeoutMs: number;
}

export const ACTIONS = ['tap', 'long_press', 'swipe', 'type', 'clear', 'scroll_to', 'back', 'restart', 'picture', 'see', 'not_see', 'equals', 'contains'];
/** These steps check something. */
const CHECKING = ['see', 'not_see', 'equals', 'contains'];
const WITHOUT_ELEMENT = ['swipe', 'back', 'restart', 'picture'];
const DIRECTIONS = ['up', 'down', 'left', 'right'];
export class AndroidStep {
  @IsIn(ACTIONS)
  action: string;
  /** How the element is found: by its text, a part of it, its resource id, its description for screen readers, or XPath. */
  @IsOptional() @IsIn(['text', 'part', 'id', 'description', 'xpath'])
  by?: string;
  @IsOptional() @IsString() @MaxLength(1000)
  target?: string;
  /** What to type or to compare with, or where a swipe goes: up, down, left or right, as the finger moves. */
  @IsOptional() @IsString() @MaxLength(5000)
  value?: string;
}
/** Uses an app step by step, as a person would. */
export class AndroidDefinition {
  /** Deletes the data of the app first, so that it starts as after the installation. */
  @IsBoolean()
  fresh: boolean;
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one step.' }) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AndroidStep)
  steps: AndroidStep[];
  /** When a video of the screen is kept. Without a choice: if the test fails. */
  @IsOptional() @IsIn(['off', 'failed', 'always'])
  record?: string;
  /** How long each step waits for its element. */
  @IsInt() @Min(1000) @Max(120_000)
  timeoutMs: number;
}
export function requireValidSteps(d: AndroidDefinition): void {
  d.steps.forEach((s, i) => {
    if (!WITHOUT_ELEMENT.includes(s.action) && (!s.by || !s.target?.trim())) throw new BadRequestException(`Step ${i + 1}: say which element.`);
    if (s.action === 'swipe' && !DIRECTIONS.includes(s.value ?? '')) throw new BadRequestException(`Step ${i + 1}: swipe up, down, left or right.`);
    if (['type', 'contains'].includes(s.action) && !s.value) throw new BadRequestException(`Step ${i + 1}: enter the text.`);
    if (s.action === 'equals' && s.value === undefined) throw new BadRequestException(`Step ${i + 1}: enter the text.`);
  });
  if (!d.steps.some((s) => CHECKING.includes(s.action))) throw new BadRequestException('Add a step that checks something, such as "Should see". A test without a check proves nothing.');
}

const NEEDS_TARGET = ['header', 'json', 'value', 'every'];

/** Rules that span several fields. */
export function requireValid(definition: { checks: (Check & { type: string })[]; extract?: Extract[] }): void {
  definition.checks.forEach((c, i) => {
    const refuse = (message: string): never => { throw new BadRequestException(`Check ${i + 1}: ${message}`); };
    if (NEEDS_TARGET.includes(c.type) && !c.target?.trim()) refuse('say which field, header or column to look at.');
    if (['exists', 'not_exists'].includes(c.operator)) return;
    if (c.value === undefined || (c.value === '' && !['equals', 'not_equals'].includes(c.operator))) refuse('enter the expected value.');
    if (c.value!.includes('{{')) return; // known only when it runs
    if (['greater', 'less'].includes(c.operator) && !isNumber(c.value!)) refuse('greater and less need a number.');
    if (['status', 'time', 'rows'].includes(c.type) && ['equals', 'not_equals'].includes(c.operator) && !isNumber(c.value!)) refuse('enter a number.');
    if (c.operator === 'matches') try { new RegExp(c.value!); } catch { refuse('this is not a valid regular expression.'); }
  });
  const names = (definition.extract ?? []).map((e) => e.name);
  if (new Set(names).size !== names.length) throw new BadRequestException('Two variables have the same name.');
  const reserved = names.find((n) => RESERVED.includes(n));
  if (reserved) throw new BadRequestException(`The variable name ${reserved} is reserved.`);
}
/** The same for a load test, whose figures are numbers. */
export function requireValidLoad(d: PerformanceDefinition): void {
  requireValid(d);
  if (d.checks.some((c) => !['less', 'greater'].includes(c.operator))) throw new BadRequestException('Checks of a load test compare with "less" or "greater".');
  if (d.rampUpSeconds >= d.durationSeconds) throw new BadRequestException('The users must have started before the test ends.');
}
export function requireValidPage(d: VisualDefinition): void {
  if (!d.compare && d.accessibility === 'off') throw new BadRequestException('Compare the picture, check accessibility, or both. A test without a check proves nothing.');
}
const isNumber = (text: string): boolean => text.trim() !== '' && Number.isFinite(Number(text));
