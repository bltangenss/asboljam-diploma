# Attribution and data licence

Fabian Taigel (2019), *Restaurant Sales Data with Features*, Mendeley Data, V1, DOI [10.17632/xv5kp6mxv7.1](https://doi.org/10.17632/xv5kp6mxv7.1). The author published the original dataset under the [Creative Commons Attribution 4.0 International licence](https://creativecommons.org/licenses/by/4.0/).

`python scripts/reproduce_stuttgart_external.py` recreates the author data and the derived tables under `.cache/stuttgart-public-research/` on the reader's machine. `targets.csv` is an adaptation under the same CC BY 4.0 licence. The Predas project kept the source's recorded daily numbers of portions for the seven product categories in one restaurant in Stuttgart, Germany. It converted the dates to ISO 8601, used the original column names as product identifiers, reshaped the seven columns into rows and removed the other fields. Missing dates remain absent. Explicit zero values are preserved.

Forecasts in the locally reconstructed matrix and the aggregate evaluation in the repository are calculations by the Predas project. The original author and restaurant have not endorsed these calculations. The data contain no records from Predas customers.
