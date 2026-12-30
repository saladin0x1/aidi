/**
 * The case store: one case, all records, invariants enforced.
 *
 * The store is the only way records enter a case, so the invariants hold for
 * everything that exists:
 *
 * 1. Hash before analysis: no evidence without SHA-256.
 * 2. No orphan records: events cite existing evidence and tool runs; links
 *    cite existing entities and deriving events; findings cite existing
 *    events and tool runs.
 * 3. Claims stay claims: only `claimed` findings may lack support; only
 *    human review (setFindingState) confirms or disproves.
 *
 * InMemoryCaseStore is the reference implementation; a SQLite store with the
 * same interface comes later. Producers should write through a CaseStore and
 * never construct records directly.
 */
import type { AddFindingInput, Finding, FindingState } from "./finding.ts";
import type { EvidenceItem, RegisterEvidenceInput } from "./evidence.ts";
import { normalizeHashes, validateEvidenceInput } from "./evidence.ts";
import type {
	AddEntityInput,
	AddLinkInput,
	Entity,
	EntityLink,
} from "./entity.ts";
import { validateEntityInput, validateLinkInput } from "./entity.ts";
import type { AddEventInput, ForensicEvent } from "./event.ts";
import { validateEventInput } from "./event.ts";
import type { ForensicCase } from "./case.ts";
import type {
	EntityId,
	EventId,
	EvidenceId,
	FindingId,
	IdFactory,
	LinkId,
} from "./ids.ts";
import { randomIdFactory } from "./ids.ts";
import { systemTimestamp } from "./timestamp.ts";
import type { RecordToolRunInput, ToolRun, ToolRunOutput } from "./tool-run.ts";
import type { ToolRunId } from "./ids.ts";
import { validateToolRunInput, validateToolRunOutput } from "./tool-run.ts";
import {
	canTransitionFindingState,
	resolveFindingState,
	validateFindingInput,
} from "./finding.ts";

export interface CaseStoreOptions {
	/** Deterministic identifier factory for tests. */
	readonly idFactory?: IdFactory;
	/** Deterministic clock for tests, returning epoch milliseconds. */
	readonly now?: () => number;
}

export interface CaseStore {
	readonly caseRecord: ForensicCase;

	registerEvidence(input: RegisterEvidenceInput): EvidenceItem;
	recordToolRun(input: RecordToolRunInput): ToolRun;
	finishToolRun(id: ToolRunId, update: { status: ToolRun["status"]; error?: string }): ToolRun;
	attachOutput(id: ToolRunId, output: { readonly sha256: string; readonly bytes: number }): ToolRunOutput;
	addEvent(input: AddEventInput): ForensicEvent;
	addEvents(inputs: readonly AddEventInput[]): ForensicEvent[];
	addEntity(input: AddEntityInput): Entity;
	addLink(input: AddLinkInput): EntityLink;
	addFinding(input: AddFindingInput): Finding;
	setFindingState(id: FindingId, state: FindingState): Finding;

	getEvidence(id: string): EvidenceItem | undefined;
	getToolRun(id: string): ToolRun | undefined;
	getEvent(id: string): ForensicEvent | undefined;
	getEntity(id: string): Entity | undefined;
	getFinding(id: string): Finding | undefined;

	listEvidence(): readonly EvidenceItem[];
	listToolRuns(): readonly ToolRun[];
	listEvents(): readonly ForensicEvent[];
	listEntities(): readonly Entity[];
	listLinks(): readonly EntityLink[];
	listFindings(): readonly Finding[];
}

export class InMemoryCaseStore implements CaseStore {
	readonly caseRecord: ForensicCase;

	private readonly idFactory: IdFactory;
	private readonly now: () => number;
	private readonly evidence = new Map<string, EvidenceItem>();
	private readonly toolRuns = new Map<string, ToolRun>();
	private readonly events = new Map<string, ForensicEvent>();
	private readonly entities = new Map<string, Entity>();
	private readonly links = new Map<string, EntityLink>();
	private readonly findings = new Map<string, Finding>();

	constructor(caseRecord: ForensicCase, options: CaseStoreOptions = {}) {
		this.caseRecord = caseRecord;
		this.idFactory = options.idFactory ?? randomIdFactory();
		this.now = options.now ?? Date.now;
	}

	private nextId<T extends string>(prefix: string): T {
		return this.idFactory(prefix) as T;
	}

	private currentTime() {
		return systemTimestamp(this.now());
	}

	registerEvidence(input: RegisterEvidenceInput): EvidenceItem {
		validateEvidenceInput(input);
		const item: EvidenceItem = {
			id: this.nextId<EvidenceId>("evidence"),
			displayName: input.displayName,
			hashes: normalizeHashes(input.hashes),
			sizeBytes: input.sizeBytes,
			source: input.source,
			description: input.description,
			registeredAt: this.currentTime(),
		};
		this.evidence.set(item.id, item);
		return item;
	}

	recordToolRun(input: RecordToolRunInput): ToolRun {
		validateToolRunInput(input);
		const run: ToolRun = {
			id: this.nextId<ToolRunId>("tool-run"),
			tool: input.tool,
			args: input.args ?? {},
			status: input.status ?? "completed",
			startedAt: input.startedAt ?? this.currentTime(),
			endedAt: input.endedAt,
			error: input.error,
		};
		this.toolRuns.set(run.id, run);
		return run;
	}

	finishToolRun(id: ToolRunId, update: { status: ToolRun["status"]; error?: string }): ToolRun {
		const run = this.toolRuns.get(id);
		if (!run) throw new Error(`Unknown tool run: ${id}`);
		const finished: ToolRun = {
			...run,
			status: update.status,
			endedAt: this.currentTime(),
			error: update.error ?? run.error,
		};
		this.toolRuns.set(id, finished);
		return finished;
	}

	/** Attaches the saved answer of a run and gives it the next free label. A run keeps the answer it has. */
	attachOutput(id: ToolRunId, output: { readonly sha256: string; readonly bytes: number }): ToolRunOutput {
		const run = this.toolRuns.get(id);
		if (!run) throw new Error(`Unknown tool run: ${id}`);
		if (run.output) throw new Error(`Tool run ${id} already has an output`);
		const used = [...this.toolRuns.values()].map((other) => Number(other.output?.label.slice(1) ?? 0));
		const saved: ToolRunOutput = { label: `R${Math.max(0, ...used) + 1}`, ...output };
		validateToolRunOutput(saved);
		this.toolRuns.set(id, { ...run, output: saved });
		return saved;
	}

	addEvent(input: AddEventInput): ForensicEvent {
		validateEventInput(input);
		this.requireEvidence(input.evidenceId);
		this.requireToolRun(input.sourceToolRun);
		const event: ForensicEvent = {
			id: this.nextId<EventId>("event"),
			evidenceId: input.evidenceId,
			pathSpec: input.pathSpec,
			timestamp: input.timestamp,
			timestampDesc: input.timestampDesc,
			dataType: input.dataType,
			sourceToolRun: input.sourceToolRun,
			attributes: input.attributes ?? {},
		};
		this.events.set(event.id, event);
		return event;
	}

	addEvents(inputs: readonly AddEventInput[]): ForensicEvent[] {
		return inputs.map((input) => this.addEvent(input));
	}

	addEntity(input: AddEntityInput): Entity {
		validateEntityInput(input);
		const entity: Entity = {
			id: this.nextId<EntityId>("entity"),
			kind: input.kind,
			keys: { ...input.keys },
			displayName: input.displayName,
		};
		this.entities.set(entity.id, entity);
		return entity;
	}

	addLink(input: AddLinkInput): EntityLink {
		validateLinkInput(input);
		this.requireEntity(input.from);
		this.requireEntity(input.to);
		for (const eventId of input.derivedFrom) this.requireEvent(eventId);
		const link: EntityLink = {
			id: this.nextId<LinkId>("link"),
			from: input.from,
			to: input.to,
			relation: input.relation,
			derivedFrom: [...input.derivedFrom],
		};
		this.links.set(link.id, link);
		return link;
	}

	addFinding(input: AddFindingInput): Finding {
		validateFindingInput(input);
		const supports = [...(input.supports ?? [])];
		const toolRuns = [...(input.toolRuns ?? [])];
		for (const eventId of supports) this.requireEvent(eventId);
		for (const runId of toolRuns) this.requireToolRun(runId);
		const state = resolveFindingState({ ...input, supports, toolRuns });
		if (state !== "claimed" && supports.length === 0) {
			throw new Error(
				`Finding state ${state} requires cited supporting events; only claimed findings may lack support`,
			);
		}
		const finding: Finding = {
			id: this.nextId<FindingId>("finding"),
			questionId: input.questionId,
			claim: input.claim,
			state,
			confidence: input.confidence,
			supports,
			toolRuns,
			limitations: [...(input.limitations ?? [])],
			createdAt: this.currentTime(),
		};
		this.findings.set(finding.id, finding);
		return finding;
	}

	setFindingState(id: FindingId, state: FindingState): Finding {
		const finding = this.findings.get(id);
		if (!finding) throw new Error(`Unknown finding: ${id}`);
		if (!canTransitionFindingState(finding.state, state)) {
			throw new Error(
				`Illegal finding state transition ${finding.state} -> ${state}; only human review confirms or disproves`,
			);
		}
		if (state !== "claimed" && finding.supports.length === 0) {
			throw new Error(`Finding state ${state} requires cited supporting events`);
		}
		const updated: Finding = { ...finding, state };
		this.findings.set(id, updated);
		return updated;
	}

	getEvidence(id: string): EvidenceItem | undefined {
		return this.evidence.get(id);
	}

	getToolRun(id: string): ToolRun | undefined {
		return this.toolRuns.get(id);
	}

	getEvent(id: string): ForensicEvent | undefined {
		return this.events.get(id);
	}

	getEntity(id: string): Entity | undefined {
		return this.entities.get(id);
	}

	getFinding(id: string): Finding | undefined {
		return this.findings.get(id);
	}

	listEvidence(): readonly EvidenceItem[] {
		return [...this.evidence.values()];
	}

	listToolRuns(): readonly ToolRun[] {
		return [...this.toolRuns.values()];
	}

	listEvents(): readonly ForensicEvent[] {
		return [...this.events.values()];
	}

	listEntities(): readonly Entity[] {
		return [...this.entities.values()];
	}

	listLinks(): readonly EntityLink[] {
		return [...this.links.values()];
	}

	listFindings(): readonly Finding[] {
		return [...this.findings.values()];
	}

	private requireEvidence(id: string): void {
		if (!this.evidence.has(id)) throw new Error(`Event references unknown evidence: ${id}`);
	}

	private requireToolRun(id: string): void {
		if (!this.toolRuns.has(id)) throw new Error(`Record references unknown tool run: ${id}`);
	}

	private requireEvent(id: string): void {
		if (!this.events.has(id)) throw new Error(`Record references unknown event: ${id}`);
	}

	private requireEntity(id: string): void {
		if (!this.entities.has(id)) throw new Error(`Link references unknown entity: ${id}`);
	}

	/**
	 * Loads previously validated records into the live maps. Internal: only
	 * `restoreCaseStore` calls this, after it has checked every invariant. Not
	 * part of the `CaseStore` interface; producers never construct records
	 * directly.
	 *
	 * @internal
	 */
	hydrate(records: {
		readonly evidence: readonly EvidenceItem[];
		readonly toolRuns: readonly ToolRun[];
		readonly events: readonly ForensicEvent[];
		readonly entities: readonly Entity[];
		readonly links: readonly EntityLink[];
		readonly findings: readonly Finding[];
	}): void {
		for (const item of records.evidence) this.evidence.set(item.id, item);
		for (const run of records.toolRuns) this.toolRuns.set(run.id, run);
		for (const event of records.events) this.events.set(event.id, event);
		for (const entity of records.entities) this.entities.set(entity.id, entity);
		for (const link of records.links) this.links.set(link.id, link);
		for (const finding of records.findings) this.findings.set(finding.id, finding);
	}
}

