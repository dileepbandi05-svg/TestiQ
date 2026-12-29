import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsObject, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

/** One finding as the worker reports it. */
export class ReportedFinding {
  @IsString() @MaxLength(600)
  fingerprint: string;
  @IsIn(['zap', 'trivy', 'gitleaks'])
  tool: string;
  @IsIn(['web', 'dependency', 'configuration', 'secret'])
  category: string;
  @IsString() @MaxLength(200)
  rule: string;
  @IsString() @MaxLength(500)
  title: string;
  @IsIn(['info', 'low', 'medium', 'high', 'critical'])
  severity: string;
  @IsString() @MaxLength(40)
  confidence: string;
  @IsString() @MaxLength(6000)
  description: string;
  @IsString() @MaxLength(4000)
  solution: string;
  @IsString() @MaxLength(1000)
  location: string;
  @IsString() @MaxLength(500)
  target: string;
  @IsObject()
  details: Record<string, unknown>;
}
export class ScanReport {
  /** Tools with versions, and what was looked at. */
  @IsObject()
  summary: Record<string, unknown>;
  @IsArray() @ArrayMaxSize(3000) @ValidateNested({ each: true }) @Type(() => ReportedFinding)
  findings: ReportedFinding[];
  /** Software in a repository or image: name, version, kind, licences, purl. */
  @IsOptional() @IsArray() @ArrayMaxSize(20_000) @IsObject({ each: true })
  components?: Record<string, unknown>[];
}
