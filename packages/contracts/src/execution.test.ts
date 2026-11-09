import { describe, expect, it } from 'vitest';
import { classifyAgentReport } from './execution';

describe('classifyAgentReport', () => {
  it('reconhece pedido de aprovação no final da resposta', () => {
    expect(classifyAgentReport('Alterei o arquivo.\n\nPreciso de aprovação para continuar.')).toBe('approval');
    expect(classifyAgentReport('Aguardando aprovação.')).toBe('approval');
    expect(classifyAgentReport('Não preciso de aprovação.')).toBe('ok');
  });

  it('reconhece erro reportado no final e ignora o meio da resposta', () => {
    expect(classifyAgentReport('A execução falhou ao gravar o arquivo.')).toBe('error');
    expect(classifyAgentReport('Não foi possível executar: a ferramenta MCP do Railway não está disponível nesta sessão.')).toBe('error');
    expect(classifyAgentReport(`${'contexto '.repeat(200)}Pronto.`)).toBe('ok');
  });
});
