/**
 * BIBLIOTECA — o que as outras telas podem usar daqui (a página é carregada pela rota /biblioteca).
 *
 *   libraryItemPath(publicationId)   "/biblioteca?publicacao=<id>": a Biblioteca com o detalhe daquela publicação
 *                                    aberto (entregas por perfil e link de cada post). Ex.: "melhores vídeos" do
 *                                    Dashboard.
 *   libraryPath(filtros)             "/biblioteca?status=com-erro&...": a Biblioteca já filtrada.
 *   LIBRARY_PARAMS                   nomes dos parâmetros de consulta (busca, status, de, ate, rede, perfil,
 *                                    pagina, publicacao).
 */
export { LIBRARY_PARAMS, libraryItemPath, libraryPath, type LibraryFilters } from './library-url';
