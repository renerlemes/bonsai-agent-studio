import { useState } from 'react';
import logoUrl from '../assets/logo.png';

const STEPS = 5;

export function WelcomeScreen({
  onClose,
  onSkip,
  onLicense,
}: {
  onClose(): void;
  onSkip(): void;
  onLicense(): void;
}) {
  const [step, setStep] = useState(0);
  const next = () => setStep((current) => Math.min(current + 1, STEPS - 1));
  const back = () => setStep((current) => Math.max(current - 1, 0));
  return (
    <div className={`welcome welcome-tone-${step}`} data-testid="intro">
      {step > 0 ? (
        <button type="button" className="welcome-back" onClick={back}>
          ‹ Voltar
        </button>
      ) : null}
      {step < STEPS - 1 ? (
        <button type="button" className="welcome-skip" data-testid="intro-skip" onClick={onSkip}>
          Pular
        </button>
      ) : null}
      <div className={`welcome-body ${step > 0 ? 'illustrated' : ''}`}>
        {step === 0 ? <WelcomeHome /> : null}
        {step === 1 ? <ConversationStep /> : null}
        {step === 2 ? <WorkflowStep /> : null}
        {step === 3 ? <ProjectsStep /> : null}
        {step === 4 ? <ReadyStep /> : null}
        {step < STEPS - 1 ? (
          <button type="button" className="welcome-next" onClick={next}>
            Continuar
          </button>
        ) : (
          <div className="welcome-actions">
            <button type="button" className="welcome-next" onClick={onLicense}>
              Vincular licença
            </button>
            <button type="button" className="welcome-next ghost" onClick={onClose}>
              Começar
            </button>
          </div>
        )}
      </div>
      <div className="welcome-dots" aria-hidden="true">
        {Array.from({ length: STEPS }, (_, index) => (
          <i key={index} className={index === step ? 'on' : undefined} />
        ))}
      </div>
    </div>
  );
}

function WelcomeHome() {
  return (
    <>
      <img className="welcome-mark" src={logoUrl} alt="" />
      <h1>Boas-vindas ao Agent Studio</h1>
      <p className="welcome-lead">Agentes, skills e workflows no mesmo lugar.</p>
      <p className="welcome-text">
        Crie os agentes, acompanhe cada execução
        <br />
        e revise as alterações quando quiser.
      </p>
    </>
  );
}

function ConversationStep() {
  return (
    <>
      <div className="intro-window" aria-hidden="true">
        <div className="intro-window-bar">
          <i />
          <i />
          <i />
        </div>
        <div className="intro-chat">
          <div className="intro-term">execução da tarefa</div>
          <div className="intro-bubble">Ajuste o texto do botão e rode a revisão.</div>
          <div className="intro-cmd">
            <span>workflow revisar</span>
            <span>▶</span>
          </div>
          <div className="intro-result">
            <div>Concluído</div>
            <div>✓ revisão do diff</div>
          </div>
          <div className="intro-composer">Peça uma alteração ou aprove o resultado</div>
        </div>
      </div>
      <h1>Converse com o agente na tarefa</h1>
      <p className="welcome-text">
        A execução fica registrada no projeto.
        <br />
        Você acompanha o que o agente faz e aprova antes de seguir.
      </p>
    </>
  );
}

function WorkflowStep() {
  return (
    <>
      <div className="intro-graph" aria-hidden="true">
        <article className="intro-card">
          <strong>Revisar a tarefa</strong>
          <span className="run">em execução</span>
        </article>
        <svg className="intro-links" viewBox="0 0 72 198">
          <path className="track" d="M0 99 C 36 99, 36 29, 72 29" />
          <path className="track" d="M0 99 C 36 99, 36 99, 72 99" />
          <path className="track" d="M0 99 C 36 99, 36 169, 72 169" />
          <path className="flow" d="M0 99 C 36 99, 36 29, 72 29" />
          <path className="flow" d="M0 99 C 36 99, 36 99, 72 99" />
          <path className="flow" d="M0 99 C 36 99, 36 169, 72 169" />
        </svg>
        <div className="intro-branches">
          <article className="intro-card">
            <strong>Ler os arquivos</strong>
            <span className="done">concluído</span>
          </article>
          <article className="intro-card">
            <strong>Aplicar a alteração</strong>
            <span className="run">em execução</span>
          </article>
          <article className="intro-card">
            <strong>Conferir o diff</strong>
            <span className="run">em execução</span>
          </article>
        </div>
      </div>
      <h1>Veja o workflow em andamento</h1>
      <p className="welcome-text">
        Cada etapa mostra o que está fazendo agora.
        <br />
        Os passos ficam ligados à execução, do início até a revisão.
      </p>
    </>
  );
}

function ProjectsStep() {
  return (
    <>
      <div className="intro-window intro-split" aria-hidden="true">
        <div className="intro-window-bar">
          <i />
          <i />
          <i />
        </div>
        <div className="intro-split-body">
          <div className="intro-sessions">
            <p>Tarefas</p>
            <span>Ajustar o botão</span>
            <span className="on">Revisar o diff</span>
            <span>Atualizar o texto</span>
          </div>
          <div className="intro-permission">
            <p>O agente quer editar um arquivo do projeto.</p>
            <div>
              <span>Permitir</span>
              <span>Negar</span>
            </div>
          </div>
        </div>
      </div>
      <h1>Cada projeto no seu quadro</h1>
      <p className="welcome-text">
        Tarefas e execuções ficam no projeto,
        <br />e a lista mostra o que espera a sua aprovação.
      </p>
    </>
  );
}

function ReadyStep() {
  return (
    <>
      <ul className="intro-check" aria-hidden="true">
        <li>
          <span className="ok">✓</span>
          <span>
            <strong>Agent Studio</strong>
            <small>Neste computador</small>
          </span>
          <em>Pronto</em>
        </li>
        <li>
          <span className="wait">○</span>
          <span>
            <strong>Assistentes</strong>
            <small>Instale e autentique para executar</small>
          </span>
          <em>Pendente</em>
        </li>
        <li>
          <span className="wait">○</span>
          <span>
            <strong>Licença</strong>
            <small>Sem licença neste computador</small>
          </span>
          <em>Pendente</em>
        </li>
      </ul>
      <h1>Tudo pronto para começar?</h1>
      <p className="welcome-text">
        O Agent Studio organiza projetos, agentes e workflows neste computador.
        <br />
        Os assistentes são instalados e autenticados por você.
      </p>
    </>
  );
}
