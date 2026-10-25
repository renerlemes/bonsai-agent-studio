export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: string,
    public readonly to: string,
    public readonly subject: string,
  ) {
    super(`Transição inválida de ${subject}: ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

/** Máquina de estados explícita: só aceita transições declaradas na tabela. */
export class StateMachine<S extends string> {
  private current: S;

  constructor(
    private readonly transitions: Readonly<Record<S, readonly S[]>>,
    initial: S,
    private readonly subject = 'estado',
  ) {
    this.current = initial;
  }

  get state(): S {
    return this.current;
  }

  canTransition(to: S): boolean {
    return this.transitions[this.current].includes(to);
  }

  isTerminal(): boolean {
    return this.transitions[this.current].length === 0;
  }

  transition(to: S): S {
    if (!this.canTransition(to)) {
      throw new InvalidTransitionError(this.current, to, this.subject);
    }
    const from = this.current;
    this.current = to;
    return from;
  }
}
