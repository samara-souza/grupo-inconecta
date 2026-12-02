import { fail } from './errors.js';

// Calculado em centavos inteiros para evitar diferenças de arredondamento.
export function calcularDesconto(valorOriginalCentavos, descontoCentavos=0, motivo=''){
 const original=Number(valorOriginalCentavos), desconto=Number(descontoCentavos);
 fail(Number.isSafeInteger(original)&&original>0,'Valor original inválido.');
 fail(Number.isSafeInteger(desconto)&&desconto>=0,'O desconto deve ser um valor válido em centavos.');
 fail(desconto<=original,'O desconto não pode superar o valor da cobrança.');
 fail(typeof motivo==='string'&&motivo.trim().length<=240,'O motivo do desconto deve ter até 240 caracteres.');
 return {valorOriginalCentavos:original,descontoCentavos:desconto,valorRecebidoCentavos:original-desconto,descontoMotivo:desconto?motivo.trim():''};
}
